import { loadTrafficDetail } from './trafficDetail';
import * as THREE from 'three';
import { QUALITY } from '../quality';
import { TRAFFIC_CAR_SPECS, TrafficCarSpec, TrafficCarTemplate, buildTrafficCarTemplate } from './TrafficCarModels';
import { FEATURES } from '../debug/features';
import { CyclistModel } from './CyclistModel';
import { DAM_CREST_LINE } from './tresnaDam';
import { freezeStatic, skipMatricesWhileHidden } from './sceneGraph';
import {
  ColliderBox,
  WORLD_BOUNDS,
  deckLevelAt,
  getBridgeDeckHeight,
  getRoadSurfaceHeight,
  getTerrainHeight,
  getWheelSurfaceY,
  isPointInLake,
} from './mapData';
import { isBelowDam } from './przegibekCorridor';
import { PEDESTRIAN_CROSSINGS, PedestrianCrossing } from './RoadBuilder';
import {
  EDGE_CELL,
  TrafficEdge,
  TrafficLane,
  TrafficNode,
  cellKey,
  isEdgeLive,
  laneOf,
  laneOffset,
  refreshLive,
  trafficGraph,
} from './trafficNetwork';
import { DriverTemper, MAX_BRAKE, PathPlace, cruiseAccel, followAccel, makeTemper, placeOnPath } from './driving';

interface RouteSample {
  x: number;
  z: number;
  heading: number;
}

/** A junction on a car's way: where it stops if it must give way, and where it is through. */
interface JunctionPass {
  node: TrafficNode;
  /** Path distance of the stop line (end of the incoming lane) and of the far side. */
  dStop: number;
  dExit: number;
  inEdge: TrafficEdge;
  inFwd: boolean;
  outEdge: TrafficEdge;
  outFwd: boolean;
  /** Unit direction arriving. */
  inX: number;
  inZ: number;
  /** -1 left, 0 straight, 1 right, 2 U-turn. */
  turn: number;
  /** Comes from a lower road class than another arm: gives way. */
  minor: boolean;
}

/**
 * The way a car is going to drive: lanes and the curves joining them at the nodes, planned a
 * little way ahead and dropped behind it, as one polyline with a speed limit per point.
 */
interface CarPath {
  xs: number[];
  zs: number[];
  cum: number[];
  /** Curvature, braking and end-of-plan speed limit (m/s) at each point. */
  lim: number[];
  passes: JunctionPass[];
  /** The last lane appended (planning continues from its end). */
  edge: TrafficEdge | null;
  fwd: boolean;
  /** Nothing could be planned past the end (unloaded road ahead, one-way dead end). */
  stuckEnd: boolean;
}

/** What a cyclist has that a car does not. */
interface Rider {
  model: CyclistModel;
  /** Speed on the flat (m/s), and what the slope makes of it now. */
  flat: number;
  slope: number;
  slopeIn: number;
  lastHeading: number;
  turn: number;
  /** Line kept to the right of the car's lane (m). */
  keep: number;
  lamps: THREE.Sprite[];
}

/** A vehicle in the traffic: a car, or a cyclist when `rider` is set. */
interface TrafficCar {
  rider: Rider | null;
  id: string;
  label: string;
  spec: TrafficCarSpec;
  paintColor: number;
  active: boolean;
  path: CarPath;
  distance: number;
  cruiseSpeed: number;
  currentSpeed: number;
  heading: number;
  x: number;
  z: number;
  halfWidth: number;
  halfLength: number;
  /** Half wheelbase: both axles follow the lane path, the body lies along their chord. */
  axleHalf: number;
  /** Normal of the plane through the four wheel contacts (the body is tilted to it). */
  normal: THREE.Vector3;
  /** Wheel contact points in the body frame (root origin, -z forward): axles and track of the model. */
  wheelFrontZ: number;
  wheelRearZ: number;
  wheelX: number;
  isBraking: boolean;
  root: THREE.Group;
  modelHolder: THREE.Group;
  nightGlowMesh: THREE.Mesh | null;
  /** Headlight glare sprites, shown only while the driver flashes the player. */
  flashSprites: THREE.Sprite[];
  /** Seconds this car has been held up by the player. */
  blockedTime: number;
  /** Seconds until the driver next honks and flashes. */
  nextProtest: number;
  /** Seconds left of the current headlight-flash burst (0 = none). */
  flashLeft: number;
  /** Horn pitch multiplier, fixed per car. */
  hornPitch: number;
  /** Sideways shift off the lane path (m, + = right) while driving around a parked vehicle. */
  sideOffset: number;
  sideVel: number;
  shadowCasters: THREE.Mesh[];
  /** 0 drawn with its shadow, 2 drawn without, 3 not drawn; -1 = not decided yet. */
  lodLevel: number;
  detail?: { paint: THREE.Mesh; trim: THREE.Mesh; lamps: THREE.Mesh; shadowPlane: THREE.Mesh; near: boolean };
  /** The junction it has been let into (until its tail is out the far side). */
  admitted: JunctionPass | null;
  /** Next junction ahead and the distance from the nose to its stop line (this frame). */
  next: JunctionPass | null;
  toStop: number;
  /** Seconds waiting to be let into the junction ahead. */
  waitTime: number;
  /** Seconds standing still for anything but the player. */
  stillTime: number;
  /** Who is driving: headway, patience, manners (drawn afresh for each car that appears). */
  temper: DriverTemper;
  /** Current acceleration, m/s² (eased: nobody brakes or pulls off in an instant). */
  accel: number;
  /** Backing up to get round something it stopped too close to. */
  reversing: boolean;
  /** Seconds left standing after a knock from the player, hazard lights on. */
  shock: number;
  /** Seconds until the driver can be frightened into flashing and honking again. */
  fright: number;
  /** The junction at which this driver has let the player out (once each), and the seconds given so far. */
  courtesyAt: JunctionPass | null;
  courtesyTime: number;
  /** Amber lamps: front and rear, left pair then right pair; red brake glare at the rear. */
  blinkers: [THREE.Sprite[], THREE.Sprite[]];
  brakeSprites: THREE.Sprite[];
}

/** Someone or something on the road, as a driver sees it. */
interface RoadUser {
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  halfLength: number;
  halfWidth: number;
}

/** The player as traffic sees them. Not given while they are on or in the water. */
export interface TrafficPlayer extends RoadUser {
  kind: 'car' | 'bike' | 'foot';
  /** Height of their wheels or feet (under a viaduct they are not in the way of the cars on it). */
  y: number;
  /** How hard they hit something in the last frame, 0..1. */
  impact: number;
}

/** Something standing or slow that a driver goes round when there is room. */
interface Passable extends RoadUser {
  /** Air left between the two bodies. */
  clearance: number;
  /** Nobody is in it or it has stood long enough: go round; false: a moving rider or walker (needs a clear road ahead). */
  still: boolean;
}

const MAX_LATERAL_ACCEL = 3.2; // m/s²
const PLANNED_DECEL = 3.8; // m/s²
const MIN_CORNER_SPEED = 2.2;
const SPEED_CAP = 40;

function pathIndexAt(p: CarPath, d: number): number {
  const cum = p.cum;
  let lo = 0;
  let hi = cum.length - 2;
  if (hi <= 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function samplePath(p: CarPath, distance: number, out: RouteSample): RouteSample {
  const n = p.xs.length;
  if (n < 2) {
    out.x = p.xs[0] ?? 0;
    out.z = p.zs[0] ?? 0;
    return out;
  }
  const total = p.cum[n - 1];
  const d = Math.max(0, Math.min(total, distance));
  const i = pathIndexAt(p, d);
  const segLen = p.cum[i + 1] - p.cum[i] || 1;
  const t = (d - p.cum[i]) / segLen;
  const ax = p.xs[i];
  const az = p.zs[i];
  const bx = p.xs[i + 1];
  const bz = p.zs[i + 1];
  out.x = ax + (bx - ax) * t;
  out.z = az + (bz - az) * t;
  out.heading = Math.atan2(-(bx - ax), -(bz - az));
  return out;
}

function pathSpeedLimit(p: CarPath, distance: number): number {
  const n = p.xs.length;
  if (n < 2) return 0;
  const d = Math.max(0, Math.min(p.cum[n - 1], distance));
  const i = pathIndexAt(p, d);
  const segLen = p.cum[i + 1] - p.cum[i] || 1;
  const t = (d - p.cum[i]) / segLen;
  return p.lim[i] + (p.lim[i + 1] - p.lim[i]) * t;
}

const sA: RouteSample = { x: 0, z: 0, heading: 0 };
const sB: RouteSample = { x: 0, z: 0, heading: 0 };

/** Recomputes the curvature limits from point `from` on, then the braking limits back over the whole path. */
function computeLimits(p: CarPath, from: number): void {
  const n = p.xs.length;
  const win = 3;
  for (let i = Math.max(0, from); i < n; i++) {
    samplePath(p, p.cum[i] - win, sA);
    samplePath(p, p.cum[i] + win, sB);
    const span = Math.min(p.cum[n - 1], p.cum[i] + win) - Math.max(0, p.cum[i] - win);
    const curvature = span > 0.5 ? Math.abs(wrapAngle(sB.heading - sA.heading)) / span : 0;
    p.lim[i] = curvature > 1e-4 ? Math.min(SPEED_CAP, Math.max(MIN_CORNER_SPEED, Math.sqrt(MAX_LATERAL_ACCEL / curvature))) : SPEED_CAP;
  }
  // The plan ends here: be able to stop by then (planning keeps it well ahead in practice)
  p.lim[n - 1] = 0;
  for (let i = n - 2; i >= 0; i--) {
    const seg = p.cum[i + 1] - p.cum[i];
    const v = Math.sqrt(p.lim[i + 1] * p.lim[i + 1] + 2 * PLANNED_DECEL * seg);
    if (v < p.lim[i]) p.lim[i] = v;
  }
}

function pushPoint(p: CarPath, x: number, z: number): void {
  const n = p.xs.length;
  if (n > 0) {
    const d = Math.hypot(x - p.xs[n - 1], z - p.zs[n - 1]);
    if (d < 0.25) return;
    p.cum.push(p.cum[n - 1] + d);
  } else {
    p.cum.push(0);
  }
  p.xs.push(x);
  p.zs.push(z);
  p.lim.push(SPEED_CAP);
}

/** How busy the roads are by the hour (1 = rush hour). */
const HOURLY = [0.12, 0.08, 0.06, 0.06, 0.1, 0.3, 0.65, 1, 1, 0.8, 0.75, 0.75, 0.8, 0.8, 0.85, 0.95, 1, 1, 0.85, 0.65, 0.5, 0.38, 0.27, 0.18];
function hourlyTraffic(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const i = Math.floor(h);
  const f = h - i;
  return HOURLY[i] + (HOURLY[(i + 1) % 24] - HOURLY[i]) * f;
}

/** What the game tells traffic each frame beyond the positional arguments. */
export interface TrafficContext {
  /** Hour of day (how many cars are out). */
  hour: number;
  /** The view is frosted over (a jump's hold): cars may be put anywhere, nobody sees it. */
  masked: boolean;
  /** The camera (last frame's): no car appears inside its view. */
  camera: THREE.Camera | null;
  /** Weather grip 0..1 (1 dry): drivers slow down on wet roads. */
  grip: number;
  /** People waiting at the kerb to cross or crossing (drivers yield to them at a zebra). */
  crossers?: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  /** The player on the road; null while they are in the water or aboard the boat. */
  player?: TrafficPlayer | null;
}

/** Spawn candidates: road pieces inside the ring, weighted by how many cars they carry. */
interface SpawnPiece {
  edge: TrafficEdge;
  s0: number;
  s1: number;
  w: number;
  /** Cumulative weight for cyclists (who also ride where cars may not go). */
  ride: number;
}

export interface TrafficStats {
  /** Cars, without the cyclists. */
  count: number;
  cyclists: { count: number; desired: number };
  desired: number;
  cap: number;
  ringRadius: number;
  /** Cars per km of live road inside the ring. */
  perKm: number;
  liveKm: number;
  byArea: { core: number; basin: number; corridor: number; belowDam: number };
  waiting: number;
  spawned: number;
  recycled: number;
  forcedAdmits: number;
  /** Horns sounded so far, drivers pulled out round something now, and those standing with hazard lights on. */
  honks: number;
  passing: number;
  hazards: number;
  maxWait: number;
  graph: { nodes: number; edges: number; junctions: number };
  /** Zebra crossings round the mover, those with someone on or at them, cars giving way now, and cars that have given way so far. */
  zebras: { near: number; busy: number; yielding: number; yieldedTotal: number };
  /** Worst tyre-to-ground gap (m, + floating, - sunk) over every car, and over the drawn ones, and which model. */
  wheelGap: { maxAbs: number; drawnMaxAbs: number; worst: string };
}

const COLLIDER_PARTS = 3;
const GLOW_HALF_LENGTH = 7;
const GLOW_OPACITY = 0.7;

/**
 * Soft twin-beam light pool for NPC headlights: two lobes that start at the lamps, widen and
 * fade with distance, and reach zero at every edge of the plane (no visible rectangle).
 * Texture top (v = 1) is the far end of the beam.
 */
function createHeadlightPoolTexture(): THREE.CanvasTexture {
  const W = 128;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const smooth = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let py = 0; py < H; py++) {
    const v = 1 - (py + 0.5) / H; // 0 at the bumper, 1 at full reach
    const along = smooth(0, 0.07, v) * Math.pow(1 - v, 1.7);
    const spread = 0.1 + 0.42 * v;
    for (let px = 0; px < W; px++) {
      const u = ((px + 0.5) / W) * 2 - 1;
      let lobes = 0;
      for (const lamp of [-0.26, 0.26]) {
        const d = (u - lamp) / spread;
        lobes += Math.exp(-d * d);
      }
      const edge = 1 - smooth(0.7, 1, Math.abs(u));
      const k = Math.min(1, lobes * 0.75) * along * edge;
      const i = (py * W + px) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round(255 * k);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function wrapAngle(a: number): number {
  let res = a;
  while (res > Math.PI) res -= Math.PI * 2;
  while (res < -Math.PI) res += Math.PI * 2;
  return res;
}

/** Driving around the player's parked vehicles. */
const PARKED_HALF_WIDTH = 1.0;
const PARKED_HALF_LENGTH = 2.1;
const PASS_GAP = 0.7; // m of air between the two bodies
const PASS_GAP_RIDER = 1.0; // the metre the highway code asks for beside a cyclist
const PASS_GAP_WALKER = 0.6;
const PASS_MAX_LEFT = 4.4; // as far as the middle of the opposite lane
const PASS_MAX_RIGHT = 1.0; // only a nudge toward the verge
const PASS_SPEED = 5.5; // m/s
const PASS_WAIT_GAP = 6; // m left behind a standing vehicle, to be able to pull out
const SIGNAL_DISTANCE = QUALITY.name === 'mobile' ? 70 : 110; // indicators and brake glare are drawn this near
const FLASH_BURST = 0.52; // two 0.14 s flashes with a 0.12 s gap, then dark
const flashOn = (left: number): boolean => {
  const t = FLASH_BURST - left;
  return (t >= 0 && t < 0.14) || (t >= 0.26 && t < 0.4);
};

/** Soft round glare for a flashed headlight. */
function createFlashGlareTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,246,220,0.85)');
  g.addColorStop(0.5, 'rgba(255,236,190,0.22)');
  g.addColorStop(1, 'rgba(255,230,180,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Fleet size by tier: a phone draws fewer cars, in a smaller ring; near the player the roads are as busy. */
const FLEET = QUALITY.name === 'mobile' ? 20 : 36;
/** Outer edge of the ring cars live in (m from the mover), before the fleet cap shrinks it. */
const RING_MAX = 700;
/** Nearer than this a car never appears (even out of sight: it could be turned to at once). */
const SPAWN_MIN = 45;
const SPAWN_GAP = 18;
/** Cyclists: few, most of them on the mountain roads and round the dam. */
const RIDERS = QUALITY.name === 'mobile' ? 3 : 5;
const RIDER_HALF_LENGTH = 0.9;
const RIDER_HALF_WIDTH = 0.3;
/** Kept from the edge of the asphalt (m). */
const RIDER_EDGE = 1;
const DAM_REACH = 1100;
const LOOK_AHEAD = 70;

/**
 * NPC traffic on every road of the map: the Zarzecze core, the whole streamed basin (Tresna,
 * Oczków, Zadziele, Żywiec, Pietrzykowice) and the mountain road corridors, one road graph
 * (trafficNetwork.ts) with real routes through the junctions.
 *
 * - Cars exist in a ring around the mover. How many depends on the real place: each road's class
 *   and how built-up it is (busy DW 948 and Żywiec streets, quiet village lanes), and the hour.
 *   They appear only where nobody looks (beyond the fog or out of the camera's view, or behind a
 *   jump's veil) and only on asphalt that is live (a chunk's roads go live with its job); they
 *   are recycled once far behind.
 * - At each node a driver picks the next road (mostly straight on, mostly the busier road), turns
 *   on a curve through the junction, and gives way: a car from a lower class road waits for the
 *   cars on the main road, and nobody enters a junction across another car's path inside it.
 * - Everything the old village traffic did, everywhere: stops for villagers, for the player's
 *   parked vehicles (drives round them when there is room) and at closed level crossings, honks
 *   and flashes at a player who blocks it, lamps and headlight pools after dark. Every car is a
 *   solid box for the movers (getDynamicColliders()).
 * - Now and then a cyclist (CyclistModel.ts, `rider`): in the same lanes by the same rules, but near
 *   the right-hand edge, at a speed the slope allows; cars overtake with a metre to spare when the
 *   other lane is clear. Few, most on the mountain roads and round the dam (ridersWanted()).
 * - The fleet is a fixed pool built at load (so its shaders are compiled with the rest): a phone
 *   has a smaller pool and ring, the density on the roads near the player is the same.
 */
export class TrafficSystem {
  public readonly group = new THREE.Group();

  private readonly pool: TrafficCar[] = [];
  private readonly riderPool: TrafficCar[] = [];
  /** Everyone driving: the cars, and the cyclists among them. */
  private readonly cars: TrafficCar[] = [];
  private riders = 0;
  private desiredRiders = 0;
  /** Seconds until the next cyclist may turn up. */
  private riderWait = 0;
  private closeups = new Map<string, TrafficCarTemplate>();
  private readonly loading = loadTrafficDetail().then(
    (fleet) => { this.closeups = fleet; },
    (error) => console.warn('Using distance models for traffic', error),
  );
  private readonly templates = new Map<string, TrafficCarTemplate>();
  private readonly paintMats = new Map<number, THREE.MeshStandardMaterial>();
  private readonly trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.08 });
  private readonly carTrim = this.createCarTrim();
  private readonly lampMat = this.createLampMaterial();
  private lampsLit = false;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly headlightPoolTex = createHeadlightPoolTexture();
  private readonly flashGlareMat = new THREE.SpriteMaterial({
    map: createFlashGlareTexture(),
    color: 0xfff4dc,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  private readonly blinkerMat = new THREE.SpriteMaterial({ map: this.flashGlareMat.map, color: 0xff8a10, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  private readonly brakeMat = new THREE.SpriteMaterial({ map: this.flashGlareMat.map, color: 0xff1c10, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  private clock = 0;
  private night = false;
  private player: TrafficPlayer | null = null;
  /** Seconds the player's vehicle has been standing. */
  private playerStill = 0;
  private playerAtX = NaN;
  private playerAtZ = NaN;
  /** The player stands for a reason a driver can see (a queue, a closed barrier, someone on a zebra). */
  private playerExcused = false;
  private readonly passables: Passable[] = [];
  /** The player's own entry there, when drivers go round them. */
  private playerListed: Passable | null = null;
  private readonly place: PathPlace = { ahead: 0, side: 0, dx: 0, dz: 0 };
  private readonly placeB: PathPlace = { ahead: 0, side: 0, dx: 0, dz: 0 };
  /** Called when a driver held up by the player sounds the horn. */
  public onHonk?: (x: number, z: number, pitch: number, long: boolean) => void;

  // Population
  private lastMoverX = NaN;
  private lastMoverZ = NaN;
  /** Seconds left in which a car may appear in view: the view itself just changed (a cut). */
  private cutWindow = 0;
  private ringTimer = 0;
  private spawnTimer = 0;
  /** The closed level crossings of the last update (no car is put down between their barriers). */
  private closedGates: ReadonlyArray<{ x: number; z: number; half: number }> = [];
  /** Zebra crossings someone is on or waiting at this frame (cars stop before them). */
  private readonly busyZebras: PedestrianCrossing[] = [];
  private zebrasNear = 0;
  private zebraYielding = 0;
  private zebraYieldedTotal = 0;
  private readonly zebraHeld = new Set<TrafficCar>();
  private ringRadius = RING_MAX;
  private desired = 0;
  private liveKm = 0;
  private readonly pieces: SpawnPiece[] = [];
  private piecesWeight = 0;
  private piecesRide = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private frustumValid = false;
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 3.2);
  private cullDistance = Infinity;
  private viewX = 0;
  private viewZ = 0;
  private stats = { spawned: 0, recycled: 0, forcedAdmits: 0, honks: 0 };

  // Per-frame scratch (no allocations in update)
  private readonly frontAxle: RouteSample = { x: 0, z: 0, heading: 0 };
  private readonly rearAxle: RouteSample = { x: 0, z: 0, heading: 0 };
  private readonly poseNormal = new THREE.Vector3();
  private readonly poseQuat = new THREE.Quaternion();
  private readonly wheelTmp = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly tiltQuat = new THREE.Quaternion();
  private readonly yawQuat = new THREE.Quaternion();
  private readonly colliderPool: ColliderBox[] = [];
  private readonly colliders: ColliderBox[] = [];
  private colliderX = 0;
  private colliderZ = 0;
  private readonly edgeStamp = new Map<TrafficEdge, number>();
  private stamp = 0;

  constructor() {
    this.shadowTex = this.createContactShadowTexture();
    for (const spec of TRAFFIC_CAR_SPECS) this.templates.set(spec.id, buildTrafficCarTemplate(spec));
    trafficGraph();
    for (let k = 0; k < FLEET; k++) {
      const spec = TRAFFIC_CAR_SPECS[k % TRAFFIC_CAR_SPECS.length];
      const colorIdx = Math.floor(k / TRAFFIC_CAR_SPECS.length) % spec.paintColors.length;
      const car = this.createCarContainer(`traffic_${k}`, spec, spec.paintColors[colorIdx], 10.6 + ((k * 1.37) % 4.6));
      car.root.visible = false;
      this.pool.push(car);
      this.group.add(car.root);
    }
    for (let k = 0; k < RIDERS; k++) {
      const rider = this.createRider(k);
      rider.root.visible = false;
      this.riderPool.push(rider);
      this.group.add(rider.root);
    }
    for (let p = 0; p < (FLEET + RIDERS) * COLLIDER_PARTS; p++) this.colliderPool.push({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: 'Traffic' });
  }

  private createLampMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.1, emissive: 0xffffff, emissiveIntensity: 0 });
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;'
      );
    };
    return mat;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);
    ctx.save();
    ctx.scale(1, 2);
    const grad = ctx.createRadialGradient(64, 64, 16, 64, 64, 60);
    grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.72)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.42)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
  }

  private createCarTrim(): THREE.MeshStandardMaterial {
    const mat = this.trimMat.clone();
    // Only the blue-tinted glass in the trim palette reflects the sharp sky.
    // Keep rubber matte, with no separate pass for the windows.
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         float glazing = step(vColor.r * 1.8 + 0.015, vColor.b);
         roughnessFactor = mix(roughnessFactor, 0.105, glazing);`
      ).replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.42, glazing);'
      );
    };
    return mat;
  }

  private createCarContainer(id: string, spec: TrafficCarSpec, paintColor: number, cruiseSpeed: number): TrafficCar {
    const root = new THREE.Group();
    skipMatricesWhileHidden(root); // culled by distance in updateDetail(), hidden while pooled
    const modelHolder = new THREE.Group();
    root.add(modelHolder);

    const bodyWidth = spec.width;
    const bodyLength = spec.length;
    const template = this.templates.get(spec.id)!;
    let paintMat = this.paintMats.get(paintColor);
    if (!paintMat) {
      paintMat = new THREE.MeshStandardMaterial({ color: paintColor, roughness: 0.29, metalness: 0.3 });
      this.paintMats.set(paintColor, paintMat);
    }
    const paint = new THREE.Mesh(template.paint, paintMat);
    const trim = new THREE.Mesh(template.trim, this.carTrim);
    const lamps = new THREE.Mesh(template.lamps, this.lampMat);
    for (const mesh of [paint, trim]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    modelHolder.add(paint, trim, lamps);
    freezeStatic(modelHolder);

    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyWidth * 1.25, bodyLength * 1.08),
      new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.025, 0);
    root.add(shadowPlane);

    const nightGlowMat = new THREE.MeshBasicMaterial({
      color: 0xfff1d6,
      map: this.headlightPoolTex,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const nightGlowMesh = new THREE.Mesh(new THREE.PlaneGeometry(bodyWidth * 2.9, GLOW_HALF_LENGTH * 2), nightGlowMat);
    nightGlowMesh.rotation.x = -Math.PI / 2;
    nightGlowMesh.visible = false;
    nightGlowMesh.position.set(0, 0.06, -bodyLength * 0.5 + 0.2 - GLOW_HALF_LENGTH);
    root.add(nightGlowMesh);

    const flashSprites: THREE.Sprite[] = [];
    for (const side of [-1, 1]) {
      const sprite = new THREE.Sprite(this.flashGlareMat);
      sprite.scale.setScalar(1.15);
      sprite.position.set(side * 0.62, spec.noseY - 0.14, -bodyLength * 0.5 - 0.04);
      sprite.visible = false;
      root.add(sprite);
      flashSprites.push(sprite);
    }
    const lampSprite = (mat: THREE.SpriteMaterial, x: number, y: number, z: number, size: number): THREE.Sprite => {
      const sprite = new THREE.Sprite(mat);
      sprite.scale.setScalar(size);
      sprite.position.set(x, y, z);
      sprite.visible = false;
      root.add(sprite);
      return sprite;
    };
    const lampX = bodyWidth * 0.5 - 0.12;
    const tail = bodyLength * 0.5 + 0.05;
    const blinker = (side: number): THREE.Sprite[] => [
      lampSprite(this.blinkerMat, side * lampX, spec.noseY - 0.16, -tail, 0.55),
      lampSprite(this.blinkerMat, side * lampX, spec.noseY + 0.06, tail, 0.55),
    ];
    const blinkers: [THREE.Sprite[], THREE.Sprite[]] = [blinker(-1), blinker(1)];
    const brakeSprites = [-1, 1].map((side) => lampSprite(this.brakeMat, side * (lampX - 0.06), spec.noseY - 0.04, tail, 0.6));

    return {
      rider: null,
      id,
      label: spec.label,
      spec,
      paintColor,
      active: false,
      path: { xs: [], zs: [], cum: [], lim: [], passes: [], edge: null, fwd: true, stuckEnd: false },
      distance: 0,
      cruiseSpeed,
      currentSpeed: 0,
      heading: 0,
      x: 0,
      z: 0,
      halfWidth: bodyWidth * 0.5 + 0.05,
      halfLength: bodyLength * 0.5 + 0.08,
      axleHalf: bodyLength * 0.3,
      // The model's tyres (TrafficCarModels: wheel bottoms at y 0, centred between hw - 0.2 and hw + 0.025)
      wheelFrontZ: -bodyLength / 2 + spec.frontAxle,
      wheelRearZ: -bodyLength / 2 + spec.rearAxle,
      wheelX: bodyWidth / 2 - 0.0875,
      normal: new THREE.Vector3(0, 1, 0),
      isBraking: false,
      root,
      modelHolder,
      nightGlowMesh,
      flashSprites,
      blockedTime: 0,
      nextProtest: 1.2 + Math.random() * 1.6,
      flashLeft: 0,
      sideOffset: 0,
      sideVel: 0,
      detail: { paint, trim, lamps, shadowPlane, near: false },
      shadowCasters: [paint, trim],
      lodLevel: -1,
      hornPitch: 0.86 + Math.random() * 0.3,
      admitted: null,
      next: null,
      toStop: Infinity,
      waitTime: 0,
      stillTime: 0,
      temper: makeTemper(),
      accel: 0,
      reversing: false,
      shock: 0,
      fright: 0,
      courtesyAt: null,
      courtesyTime: 0,
      blinkers,
      brakeSprites,
    };
  }

  /** A cyclist: a car's record with a bike's body (no lamps but two small lights, no horn). */
  private createRider(k: number): TrafficCar {
    const root = new THREE.Group();
    skipMatricesWhileHidden(root);
    const model = new CyclistModel(k, this.trimMat);
    root.add(model.holder);
    const lamps = ([[this.flashGlareMat, 0.86, -0.62, 0.34], [this.brakeMat, 0.82, 0.42, 0.3]] as const).map(([mat, y, z, size]) => {
      const s = new THREE.Sprite(mat);
      s.scale.setScalar(size);
      s.position.set(0, y, z);
      s.visible = false;
      root.add(s);
      return s;
    });
    const spec: TrafficCarSpec = { ...TRAFFIC_CAR_SPECS[0], id: 'cyclist', label: 'Rowerzysta', length: 1.7, width: 0.5, height: 1.6 };
    return {
      rider: { model, flat: 7.5, slope: 0, slopeIn: 0, lastHeading: NaN, turn: 0, keep: 0, lamps },
      id: `cyclist_${k}`, label: spec.label, spec, paintColor: 0, active: false,
      path: { xs: [], zs: [], cum: [], lim: [], passes: [], edge: null, fwd: true, stuckEnd: false },
      distance: 0, cruiseSpeed: 7, currentSpeed: 0, heading: 0, x: 0, z: 0,
      halfWidth: RIDER_HALF_WIDTH, halfLength: RIDER_HALF_LENGTH, axleHalf: 0.5,
      wheelFrontZ: -0.52, wheelRearZ: 0.5, wheelX: 0, normal: new THREE.Vector3(0, 1, 0),
      isBraking: false, root, modelHolder: model.holder, nightGlowMesh: null, flashSprites: [],
      blockedTime: 0, nextProtest: Infinity, flashLeft: 0, hornPitch: 1, sideOffset: 0, sideVel: 0,
      shadowCasters: model.meshes, lodLevel: -1, admitted: null, next: null, toStop: Infinity,
      waitTime: 0, stillTime: 0, temper: makeTemper(), accel: 0, reversing: false, shock: 0, fright: 0,
      courtesyAt: null, courtesyTime: 0, blinkers: [[], []], brakeSprites: [],
    };
  }

  /** Every active traffic car's centre, heading, speed and half size (read-only; villagers deciding when to cross). */
  public getCarPoses(): ReadonlyArray<{ readonly x: number; readonly z: number; readonly heading: number; readonly currentSpeed: number; readonly halfLength: number; readonly halfWidth: number }> {
    return this.cars;
  }

  /** Debug API: where every traffic car is and which body type it has. */
  public debugCars(): Array<{ model: string; detailed: boolean; pos: [number, number, number]; headingDeg: number; speedKmh: number; road: string; waiting: boolean; drawn: boolean; wheelGap: number; way: Array<[number, number, number]> }> {
    return this.cars.map((car) => {
      // A hidden car's body is not placed (nothing draws it): measure the pose it would get
      const y = car.root.visible ? car.root.position.y : this.computePose(car, this.poseQuat, this.poseNormal);
      const q = car.root.visible ? car.root.quaternion : this.poseQuat;
      return {
        model: car.spec.id,
        pos: [car.x, y, car.z] as [number, number, number],
        detailed: !!car.detail?.near,
        headingDeg: (((car.heading * 180) / Math.PI) % 360 + 360) % 360,
        speedKmh: car.currentSpeed * 3.6,
        road: car.path.edge?.name ?? '',
        waiting: car.waitTime > 0.5,
        drawn: car.root.visible,
        wheelGap: Math.round(this.wheelGap(car, y, q) * 1000) / 1000,
        way: [30, 45, 60].map((m): [number, number, number] => {
          const at = samplePath(car.path, car.distance + m, sA);
          return [at.x, at.z, (((at.heading * 180) / Math.PI) % 360 + 360) % 360];
        }),
      };
    });
  }

  /**
   * Largest |gap| between a tyre's bottom and the ground under it (getWheelSurfaceY, what the
   * player's car stands on), over the four wheels, for a body at height `y` with orientation `q`.
   * Positive: floating; negative: sunk.
   */
  private wheelGap(car: TrafficCar, y: number, q: THREE.Quaternion): number {
    let worst = 0;
    const level = this.carLevel(car);
    for (const lz of [car.wheelFrontZ, car.wheelRearZ]) {
      for (const lx of [-car.wheelX, car.wheelX]) {
        const p = this.wheelTmp.set(lx, 0, lz).applyQuaternion(q);
        const gap = y + p.y - getWheelSurfaceY(car.x + p.x, car.z + p.z, true, level);
        if (Math.abs(gap) > Math.abs(worst)) worst = gap;
      }
    }
    return worst;
  }

  /** Debug API: how many cars, where, how dense, and how the junctions are coping. */
  public debugStats(): TrafficStats {
    const g = trafficGraph();
    const byArea = { core: 0, basin: 0, corridor: 0, belowDam: 0 };
    let waiting = 0;
    let maxWait = 0;
    for (const c of this.cars) {
      if (c.rider) continue;
      const inBasin = c.x >= WORLD_BOUNDS.minX && c.x <= WORLD_BOUNDS.maxX && c.z >= WORLD_BOUNDS.minZ && c.z <= WORLD_BOUNDS.maxZ;
      if (isBelowDam(c.x, c.z) && c.x <= WORLD_BOUNDS.maxX) byArea.belowDam++;
      else if (!inBasin) byArea.corridor++;
      else if (Math.abs(c.x) < 1200 && Math.abs(c.z) < 1200) byArea.core++;
      else byArea.basin++;
      if (c.waitTime > 0.5) waiting++;
      maxWait = Math.max(maxWait, c.waitTime);
    }
    return {
      count: this.cars.length - this.riders,
      cyclists: { count: this.riders, desired: this.desiredRiders },
      desired: Math.round(this.desired * 10) / 10,
      cap: FLEET,
      ringRadius: Math.round(this.ringRadius),
      perKm: this.liveKm > 0 ? Math.round(((this.cars.length - this.riders) / this.liveKm) * 100) / 100 : 0,
      liveKm: Math.round(this.liveKm * 10) / 10,
      byArea,
      waiting,
      spawned: this.stats.spawned,
      recycled: this.stats.recycled,
      forcedAdmits: this.stats.forcedAdmits,
      honks: this.stats.honks,
      passing: this.cars.filter((c) => c.sideOffset < -1).length,
      hazards: this.cars.filter((c) => c.shock > 0).length,
      maxWait: Math.round(maxWait * 10) / 10,
      graph: { nodes: g.nodes.length, edges: g.edges.length, junctions: g.nodes.filter((n) => n.junction).length },
      zebras: { near: this.zebrasNear, busy: this.busyZebras.length, yielding: this.zebraYielding, yieldedTotal: this.zebraYieldedTotal },
      wheelGap: (() => {
        let maxAbs = 0;
        let drawnMaxAbs = 0;
        let worst = '';
        for (const c of this.debugCars()) {
          const g = Math.abs(c.wheelGap);
          if (g > maxAbs) {
            maxAbs = g;
            worst = `${c.model} ${c.wheelGap} m at ${Math.round(c.pos[0])},${Math.round(c.pos[2])}${c.road ? ' ' + c.road : ''}`;
          }
          if (c.drawn) drawnMaxAbs = Math.max(drawnMaxAbs, g);
        }
        return { maxAbs, drawnMaxAbs, worst };
      })(),
    };
  }

  /** Drops every car; the ring fills again round the mover (a jump, a debug scene). */
  public clear(): void {
    while (this.cars.length) this.recycle(this.cars.length - 1);
    this.lastMoverX = NaN;
  }

  private switchBody(car: TrafficCar, near: boolean): void {
    const parts = car.detail;
    if (!parts || parts.near === near) return;
    const template = (near ? this.closeups : this.templates).get(car.spec.id);
    if (!template) return;
    parts.paint.geometry = template.paint;
    parts.trim.geometry = template.trim;
    parts.lamps.geometry = template.lamps;
    parts.near = near;
  }

  private preview?: THREE.Group;

  public async debugPreview(id: string | null, x: number, z: number, heading: number, detailed: boolean): Promise<void> {
    await this.loading;
    this.preview?.removeFromParent();
    this.preview = undefined;
    if (!id) return;
    const source = [...this.pool, ...this.cars].find(car => car.spec.id === id);
    const template = (detailed ? this.closeups : this.templates).get(id);
    if (!source || !template) throw new Error(`Unavailable traffic model: ${id}`);
    const root = new THREE.Group();
    for (const part of ['paint', 'trim', 'lamps'] as const) {
      const mesh = source.detail![part].clone();
      mesh.geometry = template[part];
      if (part === 'paint') mesh.material = this.paintMats.get(source.spec.paintColors[0])!;
      mesh.castShadow = part !== 'lamps';
      root.add(mesh);
    }
    root.add(source.detail!.shadowPlane.clone());
    const y = this.computePose({ ...source, x, z, heading }, root.quaternion, this.poseNormal);
    root.position.set(x, y, z);
    this.group.parent?.add(root);
    this.preview = root;
  }

  private updateDetail(car: TrafficCar, viewPos: THREE.Vector3, cullDistance: number): void {
    const dist = Math.hypot(car.x - viewPos.x, car.z - viewPos.z);
    car.rider?.model.setDistance(dist);
    // Re-evaluate even while the shadow LOD stays fixed (including late downloads).
    if (car.detail) {
      const range = QUALITY.name === 'mobile' ? 45 : 75;
      this.switchBody(car, FEATURES.trafficDetail && dist < range + (car.detail.near ? 4 : 0));
    }
    const slack = (level: number): number => (car.lodLevel >= level ? -3 : 3);
    const level = dist > cullDistance + slack(3) ? 3 : dist > QUALITY.trafficShadowDistance + slack(2) ? 2 : 0;
    if (level === car.lodLevel) return;
    const wasHidden = car.lodLevel === 3 || car.lodLevel === -1;
    car.lodLevel = level;
    car.root.visible = level < 3;
    for (const mesh of car.shadowCasters) mesh.castShadow = level < 2;
    if (wasHidden && level < 3) this.placeBody(car, 1, true);
  }

  // ------------------------------------------------------------------ view

  /** `level`: the car's level under / on a deck (carLevel), so one under a viaduct is tested there. */
  private inView(x: number, z: number, level?: number): boolean {
    const d = Math.hypot(x - this.viewX, z - this.viewZ);
    if (d > this.cullDistance) return false;
    if (!this.frustumValid) return true;
    this.sphere.center.set(x, getRoadSurfaceHeight(x, z, level) + 0.8, z);
    return this.frustum.intersectsSphere(this.sphere);
  }

  // ------------------------------------------------------------------ planning

  private resetPath(car: TrafficCar): void {
    const p = car.path;
    p.xs.length = 0;
    p.zs.length = 0;
    p.cum.length = 0;
    p.lim.length = 0;
    p.passes.length = 0;
    p.edge = null;
    p.stuckEnd = false;
  }

  private appendLane(p: CarPath, lane: TrafficLane, from = 0): void {
    if (from <= 0) {
      for (let i = 0; i < lane.xs.length; i++) pushPoint(p, lane.xs[i], lane.zs[i]);
      return;
    }
    let acc = 0;
    let started = false;
    for (let i = 0; i < lane.xs.length - 1; i++) {
      const l = Math.hypot(lane.xs[i + 1] - lane.xs[i], lane.zs[i + 1] - lane.zs[i]);
      if (!started && acc + l >= from) {
        const t = l > 1e-6 ? (from - acc) / l : 0;
        pushPoint(p, lane.xs[i] + (lane.xs[i + 1] - lane.xs[i]) * t, lane.zs[i] + (lane.zs[i + 1] - lane.zs[i]) * t);
        started = true;
      }
      if (started) pushPoint(p, lane.xs[i + 1], lane.zs[i + 1]);
      acc += l;
    }
    if (!started) pushPoint(p, lane.xs[lane.xs.length - 1], lane.zs[lane.zs.length - 1]);
  }

  /** Plans on past the end of the path: the next road at the node, the curve onto it, its lane. */
  private extendPath(car: TrafficCar): boolean {
    const p = car.path;
    const e = p.edge;
    if (!e) return false;
    const inLane = laneOf(e, p.fwd);
    const node = p.fwd ? e.b : e.a;
    // Candidates: every way out but straight back, on live asphalt, the right way along one-ways
    let total = 0;
    const cands = this.candScratch;
    cands.length = 0;
    for (const end of node.ends) {
      if (end.edge === e && end.atA === !p.fwd) continue;
      if (end.edge.oneWay && !end.atA) continue;
      if (!isEdgeLive(end.edge) || (end.edge.noCars && !car.rider) || (end.edge.expressway && car.rider)) continue;
      const lane = laneOf(end.edge, end.atA);
      const dot = inLane.ex * lane.sx + inLane.ez * lane.sz;
      const cross = inLane.ex * lane.sz - inLane.ez * lane.sx;
      const turn = dot > 0.82 ? 0 : dot < -0.85 ? 2 : cross > 0 ? 1 : -1;
      const far = end.atA ? end.edge.b : end.edge.a;
      let w = Math.pow(end.edge.density, 0.7) * (turn === 0 ? 2.6 : turn === 1 ? 1.2 : turn === -1 ? 1 : 0.05);
      if (far.ends.length === 1 || (!car.rider && far.ends.every((o) => o.edge === end.edge || o.edge.noCars))) w *= car.rider ? 0.001 : 0.25; // a cyclist is out for a ride, not going home
      total += w;
      cands.push({ edge: end.edge, fwd: end.atA, lane, turn, w });
    }
    let pick: { edge: TrafficEdge; fwd: boolean; lane: TrafficLane; turn: number } | null = null;
    if (cands.length) {
      let r = Math.random() * total;
      for (const c of cands) {
        r -= c.w;
        if (r <= 0) {
          pick = c;
          break;
        }
      }
      pick ??= cands[cands.length - 1];
    } else if (!e.oneWay) {
      // A dead end (or nothing loaded ahead): turn round
      pick = { edge: e, fwd: !p.fwd, lane: laneOf(e, !p.fwd), turn: 2 };
    }
    if (!pick) {
      p.stuckEnd = true;
      return false;
    }

    // The curve from the end of this lane onto the next one (a cubic, handles along the lanes)
    const n0 = p.xs.length;
    const x0 = inLane.xs[inLane.xs.length - 1];
    const z0 = inLane.zs[inLane.zs.length - 1];
    const x1 = pick.lane.xs[0];
    const z1 = pick.lane.zs[0];
    const chord = Math.hypot(x1 - x0, z1 - z0);
    const angle = Math.acos(Math.max(-1, Math.min(1, inLane.ex * pick.lane.sx + inLane.ez * pick.lane.sz)));
    const k = chord * (0.36 + 0.31 * (angle / Math.PI));
    const c0x = x0 + inLane.ex * k;
    const c0z = z0 + inLane.ez * k;
    const c1x = x1 - pick.lane.sx * k;
    const c1z = z1 - pick.lane.sz * k;
    const dStop = p.cum[p.cum.length - 1];
    const steps = Math.max(3, Math.min(14, Math.ceil(chord / 1.4)));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const b0 = u * u * u;
      const b1 = 3 * u * u * t;
      const b2 = 3 * u * t * t;
      const b3 = t * t * t;
      pushPoint(p, b0 * x0 + b1 * c0x + b2 * c1x + b3 * x1, b0 * z0 + b1 * c0z + b2 * c1z + b3 * z1);
    }
    pushPoint(p, x1, z1);
    const dExit = p.cum[p.cum.length - 1];
    if (node.junction) {
      let otherRank = 0;
      for (const end of node.ends) if (end.edge !== e) otherRank = Math.max(otherRank, end.edge.rank);
      p.passes.push({
        node, dStop, dExit, inEdge: e, inFwd: p.fwd, outEdge: pick.edge, outFwd: pick.fwd,
        inX: inLane.ex, inZ: inLane.ez, turn: pick.turn, minor: e.rank < otherRank,
      });
    }
    this.appendLane(p, pick.lane);
    p.edge = pick.edge;
    p.fwd = pick.fwd;
    computeLimits(p, Math.max(0, n0 - 4));
    return true;
  }

  private readonly candScratch: Array<{ edge: TrafficEdge; fwd: boolean; lane: TrafficLane; turn: number; w: number }> = [];

  /** Keeps the plan ahead of the car and drops what lies well behind it. */
  private maintainPath(car: TrafficCar): void {
    const p = car.path;
    const need = LOOK_AHEAD + (car.currentSpeed * car.currentSpeed) / (2 * PLANNED_DECEL);
    let guard = 6;
    while (!p.stuckEnd && p.cum[p.cum.length - 1] - car.distance < need && guard-- > 0) {
      if (!this.extendPath(car)) break;
    }
    if (car.distance > 90 && p.xs.length > 4) {
      const keepFrom = car.distance - 30;
      let k = 0;
      while (k < p.xs.length - 2 && p.cum[k + 1] < keepFrom) k++;
      if (k > 0) {
        const off = p.cum[k];
        p.xs.splice(0, k);
        p.zs.splice(0, k);
        p.cum.splice(0, k);
        p.lim.splice(0, k);
        for (let i = 0; i < p.cum.length; i++) p.cum[i] -= off;
        car.distance -= off;
        for (const pass of p.passes) {
          pass.dStop -= off;
          pass.dExit -= off;
        }
        while (p.passes.length && p.passes[0].dExit < -20) {
          if (car.admitted === p.passes[0]) car.admitted = null;
          p.passes.shift();
        }
      }
    }
  }

  // ------------------------------------------------------------------ population

  /** The roads in the ring, how many cars they want, and how far the ring reaches within the fleet. */
  private surveyRing(mx: number, mz: number, hourFactor: number): void {
    const g = trafficGraph();
    this.stamp++;
    const R = RING_MAX;
    const buckets = new Float64Array(Math.ceil(R / 25) + 1);
    const c0x = Math.floor((mx - R) / EDGE_CELL);
    const c1x = Math.floor((mx + R) / EDGE_CELL);
    const c0z = Math.floor((mz - R) / EDGE_CELL);
    const c1z = Math.floor((mz + R) / EDGE_CELL);
    const pieces = this.pieces;
    pieces.length = 0;
    const raw: Array<{ edge: TrafficEdge; s0: number; s1: number; d: number; w: number }> = [];
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const list = g.grid.get(cellKey(cx, cz));
        if (!list) continue;
        for (const e of list) {
          if (this.edgeStamp.get(e) === this.stamp) continue;
          this.edgeStamp.set(e, this.stamp);
          if (!isEdgeLive(e)) continue;
          let acc = 0;
          for (let i = 0; i < e.pts.length - 1; i++) {
            const [x1, z1] = e.pts[i];
            const [x2, z2] = e.pts[i + 1];
            const l = Math.hypot(x2 - x1, z2 - z1);
            const d = Math.hypot((x1 + x2) / 2 - mx, (z1 + z2) / 2 - mz);
            if (d < R && l > 0.1) {
              const w = (l / 1000) * e.density * hourFactor;
              if (!e.noCars) buckets[Math.floor(d / 25)] += w;
              raw.push({ edge: e, s0: acc, s1: acc + l, d, w });
            }
            acc += l;
          }
        }
      }
    }
    // The ring reaches as far as the fleet allows (a phone's smaller fleet: a smaller ring)
    let want = 0;
    let radius = R;
    for (let b = 0; b < buckets.length; b++) {
      if (want + buckets[b] > FLEET) {
        radius = b * 25;
        break;
      }
      want += buckets[b];
    }
    this.ringRadius = Math.max(150, radius);
    // Upper mountain passes (Przegibek, Żar, Kocierz): light traffic rather than valley density
    const mountainCap = THREE.MathUtils.lerp(FLEET, 5, THREE.MathUtils.smoothstep(getTerrainHeight(mx, mz), 140, 230));
    this.desired = Math.min(want, mountainCap);
    let km = 0;
    let total = 0;
    let rideTotal = 0;
    for (const r of raw) {
      if (r.d > this.ringRadius) continue;
      if (!r.edge.noCars) km += (r.s1 - r.s0) / 1000;
      if (r.d < SPAWN_MIN) continue;
      if (!r.edge.noCars) total += r.w;
      // The quiet road closed to cars is the one the cyclists come for; expressways are off-limits to bikes
      if (!r.edge.expressway) rideTotal += r.edge.noCars ? Math.max(r.w, (r.s1 - r.s0) / 400) : r.w;
      pieces.push({ edge: r.edge, s0: r.s0, s1: r.s1, w: total, ride: rideTotal });
    }
    this.liveKm = km;
    this.piecesWeight = total;
    this.piecesRide = rideTotal;
  }

  private trySpawn(moverX: number, moverZ: number, free: boolean, cyclist = false): boolean {
    const pool = cyclist ? this.riderPool : this.pool;
    const weight = cyclist ? this.piecesRide : this.piecesWeight;
    if (!pool.length || weight <= 0) return false;
    // A weighted road piece, a spot on it, a direction
    const r = Math.random() * weight;
    let lo = 0;
    let hi = this.pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((cyclist ? this.pieces[mid].ride : this.pieces[mid].w) <= r) lo = mid + 1;
      else hi = mid;
    }
    const piece = this.pieces[lo];
    const e = piece.edge;
    if (e.noCars && !cyclist) return false;
    if (cyclist && (e.expressway || e.a.ends.length === 1 || e.b.ends.length === 1)) return false;
    const fwd = e.oneWay ? true : Math.random() < 0.5;
    const s = piece.s0 + Math.random() * (piece.s1 - piece.s0);
    const lane = laneOf(e, fwd);
    // Lane distance ≈ centreline distance minus the trim at the start
    const sCentre = fwd ? s : e.len - s;
    const sl = sCentre - lane.trim0;
    if (sl < 6 || sl > lane.len - 6) return false;
    const pos = this.laneSample(lane, sl);
    const x = pos[0];
    const z = pos[1];
    const dm = Math.hypot(x - moverX, z - moverZ);
    if (dm < (free ? 28 : SPAWN_MIN) || dm > this.ringRadius) return false;
    const ahead = this.laneSample(lane, sl + 1);
    const dl = Math.hypot(ahead[0] - x, ahead[1] - z) || 1;
    const level = deckLevelAt(x, z, (ahead[0] - x) / dl, (ahead[1] - z) / dl);
    if (!free && this.inView(x, z, level)) return false;
    if (isPointInLake(x, z) && getBridgeDeckHeight(x, z, level) === null) return false;
    for (const g of this.closedGates) if (Math.hypot(g.x - x, g.z - z) < g.half + 8) return false;
    for (const o of this.cars) if (Math.abs(o.x - x) < SPAWN_GAP && Math.abs(o.z - z) < SPAWN_GAP && Math.hypot(o.x - x, o.z - z) < SPAWN_GAP) return false;

    const car = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    this.resetPath(car);
    const p = car.path;
    this.appendLane(p, lane, Math.max(0, sl - 10));
    if (p.xs.length < 2) {
      pool.push(car);
      return false;
    }
    p.edge = e;
    p.fwd = fwd;
    computeLimits(p, 0);
    car.distance = Math.min(sl, 10);
    car.active = true;
    car.temper = makeTemper();
    car.cruiseSpeed = (9.2 + Math.random() * 1.6) * car.temper.pace * (e.expressway && e.width >= 7 ? 2.15 : e.rank >= 3 ? 1.25 : e.rank >= 2 ? 1.05 : 0.95);
    if (car.rider) {
      car.rider.flat = 7 + Math.random() * 2;
      car.rider.slopeIn = 0;
      car.rider.lastHeading = NaN;
      car.rider.turn = 0;
      this.updateFootprint(car);
      this.ride(car, car.rider, 1);
    }
    car.currentSpeed = Math.min(car.cruiseSpeed, pathSpeedLimit(p, car.distance)) * 0.8;
    car.admitted = null;
    car.next = null;
    car.toStop = Infinity;
    car.waitTime = 0;
    car.stillTime = 0;
    car.sideOffset = car.rider?.keep ?? 0;
    car.sideVel = 0;
    car.accel = 0;
    car.reversing = false;
    car.shock = 0;
    car.fright = 0;
    car.courtesyAt = null;
    car.courtesyTime = 0;
    car.blockedTime = 0;
    car.nextProtest = car.temper.patience;
    car.flashLeft = 0;
    car.lodLevel = -1;
    this.maintainPath(car);
    this.placeBody(car, 1, true);
    this.cars.push(car);
    if (car.rider) this.riders++;
    this.stats.spawned++;
    return true;
  }

  private laneSample(lane: TrafficLane, s: number): [number, number] {
    let acc = 0;
    for (let i = 0; i < lane.xs.length - 1; i++) {
      const l = Math.hypot(lane.xs[i + 1] - lane.xs[i], lane.zs[i + 1] - lane.zs[i]);
      if (acc + l >= s) {
        const t = l > 1e-6 ? (s - acc) / l : 0;
        return [lane.xs[i] + (lane.xs[i + 1] - lane.xs[i]) * t, lane.zs[i] + (lane.zs[i + 1] - lane.zs[i]) * t];
      }
      acc += l;
    }
    return [lane.xs[lane.xs.length - 1], lane.zs[lane.zs.length - 1]];
  }

  private recycle(i: number): void {
    const car = this.cars[i];
    this.cars.splice(i, 1);
    car.active = false;
    car.root.visible = false;
    car.lodLevel = -1;
    car.admitted = null;
    car.next = null;
    for (const sprite of car.flashSprites) sprite.visible = false;
    this.setSignals(car, false, false, false);
    if (car.nightGlowMesh) car.nightGlowMesh.visible = false;
    if (car.rider) {
      this.riders--;
      this.riderPool.push(car);
    } else this.pool.push(car);
    this.stats.recycled++;
  }

  private populate(dt: number, moverX: number, moverZ: number, ctx: TrafficContext): void {
    if (refreshLive()) this.ringTimer = 0;
    const jumped = !Number.isFinite(this.lastMoverX) || Math.hypot(moverX - this.lastMoverX, moverZ - this.lastMoverZ) > 250;
    this.lastMoverX = moverX;
    this.lastMoverZ = moverZ;
    if (jumped) {
      // A new place: the old street's cars are far away now; the new one is filled at once
      while (this.cars.length) this.recycle(this.cars.length - 1);
      this.cutWindow = 1.5;
      this.riderWait = 0;
      this.ringTimer = 0;
    }
    this.cutWindow = Math.max(0, this.cutWindow - dt);
    const free = this.cutWindow > 0 || ctx.masked;

    this.ringTimer -= dt;
    if (this.ringTimer <= 0) {
      this.ringTimer = 1;
      this.surveyRing(moverX, moverZ, hourlyTraffic(ctx.hour));
      this.desiredRiders = this.ridersWanted(moverX, moverZ, ctx);
    }

    this.riderWait -= dt;
    this.spawnTimer -= dt;
    if (this.spawnTimer > 0 && !free) return;
    this.spawnTimer = 0.25;

    // Recycle: far behind, stuck where nobody sees, or more than the hour calls for
    let surplus = this.cars.length - this.riders - Math.round(this.desired) - 2;
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const d = Math.hypot(c.x - moverX, c.z - moverZ);
      const seen = this.inView(c.x, c.z, this.carLevel(c));
      if (seen && !free) continue;
      if (c.rider) {
        // One who has ridden off leaves the road empty for a while
        if (d > Math.max(350, this.ringRadius + 80) || (c.path.stuckEnd && c.currentSpeed < 0.5) || c.stillTime > 40 || (this.riders > this.desiredRiders && d > 150)) {
          this.recycle(i);
          this.riderWait = Math.max(this.riderWait, 15 + Math.random() * 45);
        }
        continue;
      }
      if (d > this.ringRadius + 80 || (c.path.stuckEnd && c.currentSpeed < 0.5) || c.stillTime > 40 || (surplus > 0 && d > 150)) {
        if (surplus > 0 && d <= this.ringRadius + 80) surplus--;
        this.recycle(i);
      }
    }
    const missing = Math.round(this.desired) - (this.cars.length - this.riders);
    let attempts = free ? Math.min(60, missing * 4) : Math.min(6, missing * 2);
    while (attempts-- > 0 && this.cars.length - this.riders < Math.round(this.desired) && this.pool.length) this.trySpawn(moverX, moverZ, free);
    for (let k = free ? 8 : 2; k > 0 && this.riderWait <= 0 && this.riders < this.desiredRiders; k--) {
      if (this.trySpawn(moverX, moverZ, free, true) && !free) this.riderWait = 10 + Math.random() * 25;
    }
  }

  /**
   * How many cyclists are about: a few on the mountain roads and round the dam, one somewhere
   * else now and then; by day, and hardly anyone on a wet road.
   */
  private ridersWanted(x: number, z: number, ctx: TrafficContext): number {
    if (!FEATURES.cyclists || ctx.hour < 6 || ctx.hour > 21 || ctx.grip < 0.8) return 0;
    const inBasin = x >= WORLD_BOUNDS.minX && x <= WORLD_BOUNDS.maxX && z >= WORLD_BOUNDS.minZ && z <= WORLD_BOUNDS.maxZ;
    const dam = DAM_CREST_LINE[DAM_CREST_LINE.length >> 1];
    const popular = !inBasin || isBelowDam(x, z) || Math.hypot(x - dam[0], z - dam[1]) < DAM_REACH;
    return popular ? Math.min(RIDERS, 4) : 1;
  }

  /** A cyclist's speed on this slope, the line they keep at the right-hand edge, and the bike's lean and pedals. */
  private ride(car: TrafficCar, r: Rider, dt: number): void {
    r.slopeIn -= dt;
    if (r.slopeIn <= 0) {
      r.slopeIn = 0.4;
      const fx = -Math.sin(car.heading) * 5;
      const fz = -Math.cos(car.heading) * 5;
      const level = this.carLevel(car);
      r.slope = (getWheelSurfaceY(car.x + fx, car.z + fz, true, level) - getWheelSurfaceY(car.x - fx, car.z - fz, true, level)) / 10;
      // About the same watts uphill; off the pedals downhill
      car.cruiseSpeed = r.slope > 0 ? Math.max(2.8, r.flat / (1 + r.slope * 17)) : Math.min(12.5, r.flat - r.slope * 70);
      const edge = car.path.passes.find((m) => m.dStop > car.distance)?.inEdge ?? car.path.edge;
      if (edge) r.keep = THREE.MathUtils.clamp(edge.width / 2 - laneOffset(edge) - RIDER_EDGE, 0, 2.2);
    }
    const turn = Number.isNaN(r.lastHeading) ? 0 : wrapAngle(car.heading - r.lastHeading) / dt;
    r.lastHeading = car.heading;
    r.turn += (turn - r.turn) * Math.min(1, dt * 5);
    if (car.root.visible) r.model.update(dt, car.currentSpeed, r.turn, r.slope);
    for (const s of r.lamps) s.visible = this.lampsLit;
  }

  // ------------------------------------------------------------------ junctions

  /** May these two movements share the junction at once? */
  private compatible(a: JunctionPass, b: JunctionPass): boolean {
    if (a.inEdge === b.inEdge && a.inFwd === b.inFwd) return true; // the same queue
    if (a.outEdge === b.outEdge && a.outFwd === b.outFwd) return false; // merging into one lane
    const opposite = a.inX * b.inX + a.inZ * b.inZ < -0.6;
    if (opposite && (a.turn === 0 || a.turn === 1) && (b.turn === 0 || b.turn === 1)) return true;
    if (a.turn === 1 && b.turn === 1) return true;
    return false;
  }

  /**
   * Must `m` let `o` go first, by the rules of the road? The busier road has priority; between
   * equals whoever comes from the right does, and a left turn waits for oncoming traffic.
   */
  private givesWay(m: JunctionPass, oX: number, oZ: number, oRank: number, oMinor: boolean, oTurn: number): boolean {
    if (m.minor !== oMinor) return m.minor;
    if (m.inEdge.rank !== oRank) return m.inEdge.rank < oRank;
    const dot = m.inX * oX + m.inZ * oZ;
    if (dot < -0.6) return m.turn === -1 && oTurn !== -1;
    // They drive right to left across our view: they come from the right (our right = (-inZ, inX))
    return oX * -m.inZ + oZ * m.inX < -0.5;
  }

  /** The player at this junction: 'go' nothing to wait for, 'wait' theirs first, 'invite' waiting where they could be let out. */
  private playerAtJunction(car: TrafficCar, m: JunctionPass): 'go' | 'wait' | 'invite' {
    const p = this.player;
    if (!p || p.kind === 'foot') return 'go';
    const dx = p.x - m.node.x;
    const dz = p.z - m.node.z;
    const d = Math.hypot(dx, dz);
    if (d > 45 || Math.abs(p.y - this.heightOf(car)) > 2.5) return 'go';
    const speed = Math.hypot(p.vx, p.vz);
    const size = Math.max(3, (m.dExit - m.dStop) / 2);
    const fx = -Math.sin(p.heading);
    const fz = -Math.cos(p.heading);
    // In front of us in our own lane: followed, not waited for at the line
    if (placeOnPath(car.path, car.distance, m.dStop, car.distance, p.x, p.z, 2.2, this.place) && this.place.dx * fx + this.place.dz * fz > 0.6) return 'go';
    if (d < size) return speed > 0.7 ? 'wait' : 'go';
    const toward = -(dx * fx + dz * fz) / d;
    if (toward < 0.75) return 'go';
    // Which arm are they on?
    let arm: TrafficEdge | null = null;
    let best = 0.7;
    for (const end of m.node.ends) {
      const pts = end.edge.pts;
      const q = end.atA ? pts[1] : pts[pts.length - 2];
      const l = Math.hypot(q[0] - m.node.x, q[1] - m.node.z) || 1;
      const dot = ((q[0] - m.node.x) * dx + (q[1] - m.node.z) * dz) / (l * d);
      if (dot > best) {
        best = dot;
        arm = end.edge;
      }
    }
    if (!arm || arm === m.inEdge) return 'go';
    if (speed < 0.6) return d < size + 12 && this.playerStill > 3 ? 'invite' : 'go';
    if ((d - size) / speed > 3.5) return 'go';
    const minor = arm.rank < m.node.rank;
    return this.givesWay(m, fx, fz, arm.rank, minor, 0) ? 'wait' : 'go';
  }

  /** Is the way out of the junction full? Nobody stops across it. */
  private exitBlocked(car: TrafficCar, m: JunctionPass): boolean {
    const from = m.dStop;
    const to = m.dExit + car.halfLength * 2 + 1.5;
    for (const o of this.cars) {
      if (o === car || o.currentSpeed > 0.8 || Math.abs(o.x - m.node.x) > 40 || Math.abs(o.z - m.node.z) > 40) continue;
      if (!placeOnPath(car.path, from, to, from, o.x, o.z, 1.6, this.place)) continue;
      if (-Math.sin(o.heading) * this.place.dx - Math.cos(o.heading) * this.place.dz > 0.5) return true;
    }
    return false;
  }

  /** Speed allowed by the junction ahead: wait at the stop line until the way is clear. */
  private junctionLimit(car: TrafficCar, i: number, dt: number, target: number): number {
    const m = car.next;
    if (!m || car.admitted === m) return target;
    const toStop = car.toStop;
    if (toStop > 36) return target;
    let conflict = false;
    for (let j = 0; j < this.cars.length && !conflict; j++) {
      if (j === i) continue;
      const o = this.cars[j];
      if (o.admitted && o.admitted.node === m.node && !this.compatible(m, o.admitted)) conflict = true;
      else if (o.next && o.next.node === m.node && o.admitted !== o.next && o.shock <= 0 && o.toStop < 35 && o.toStop > -2 && (o.currentSpeed > 1.5 || o.toStop < 8)) {
        const n = o.next;
        if (this.compatible(m, n) || !this.givesWay(m, n.inX, n.inZ, n.inEdge.rank, n.minor, n.turn)) continue;
        // Far enough off to go before them
        if (o.toStop > 8 && o.toStop / Math.max(1, o.currentSpeed) > 4.5) continue;
        // Equals all waiting for each other: whoever has waited longest is waved through
        if (n.minor === m.minor && o.currentSpeed < 0.6 && car.waitTime > 2 + (i % 5) * 0.5) continue;
        conflict = true;
      }
    }
    if (!conflict && toStop < 12 && this.exitBlocked(car, m)) conflict = true;
    const player = conflict ? 'go' : this.playerAtJunction(car, m);
    if (player === 'wait') conflict = true;
    else if (player === 'invite' && car.temper.courteous) {
      // Let them out of the side road: a flash of the headlights, a few seconds to go
      if (car.courtesyAt !== m && toStop > 7) {
        car.courtesyAt = m;
        car.courtesyTime = 0;
        car.flashLeft = FLASH_BURST;
      }
      if (car.courtesyAt === m && car.courtesyTime < 4) {
        if (toStop < 8) car.courtesyTime += dt;
        conflict = true;
      }
    }
    if (conflict && car.waitTime > 14 + (i % 7) * 0.5) {
      // Nobody moves (a jam the rules cannot settle): go, carefully
      conflict = false;
      this.stats.forcedAdmits++;
    }
    if (!conflict) {
      // Past the point of stopping gently, the driver is committed: the others see it coming
      if (toStop < Math.max(m.minor ? 3.5 : 7, (car.currentSpeed * car.currentSpeed) / (2 * 2.8) + 1)) {
        car.admitted = m;
        car.waitTime = 0;
        return target;
      }
      // A side road: slow to look before pulling out
      return m.minor ? Math.min(target, 4.2 + 0.45 * Math.max(0, toStop)) : target;
    }
    if (car.currentSpeed < 0.6) car.waitTime += dt;
    const room = Math.max(0, toStop - 0.6);
    return Math.min(target, Math.sqrt(2 * 3 * room));
  }

  /** Height of the road under a car, whether it is drawn or not. */
  private heightOf(car: TrafficCar): number {
    return getWheelSurfaceY(car.x, car.z, true, this.carLevel(car));
  }

  // ------------------------------------------------------------------ frame

  /**
   * `parked` lists the player's vehicles left standing empty: traffic drives around them
   * (waiting behind only while oncoming traffic is in the way or there is no room), and
   * does not honk at a car nobody sits in. The player in the road (`ctx.player`) is a road user
   * like the others: followed at a distance, given way to when the road is theirs, overtaken on a
   * bike, honked at only when they block the road for no visible reason. `gates` are closed level crossings: a car that has
   * not yet entered one waits at its barrier, one already inside drives on out. `walkers` are
   * the villagers on foot: a car stops for anyone in its path. `ctx`: the hour, a jump's veil,
   * the camera (cars appear only out of its view) and the weather's grip.
   */
  public update(
    dt: number,
    playerPos: THREE.Vector3,
    isNight: boolean,
    parked: readonly THREE.Vector3[] = [],
    gates: ReadonlyArray<{ x: number; z: number; half: number }> = [],
    viewPos: THREE.Vector3 = playerPos,
    cullDistance = Infinity,
    walkers: ReadonlyArray<{ readonly x: number; readonly z: number; readonly heading?: number; readonly speed?: number }> = [],
    ctx: TrafficContext = { hour: 12, masked: false, camera: null, grip: 1 }
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.closedGates = gates;
    this.clock += safeDt;
    this.night = ctx.hour < 6 || ctx.hour >= 22;
    this.player = ctx.player ?? null;
    if (isNight !== this.lampsLit) {
      this.lampsLit = isNight;
      this.lampMat.emissiveIntensity = isNight ? 1.4 : 0;
    }
    this.viewX = viewPos.x;
    this.viewZ = viewPos.z;
    this.cullDistance = cullDistance;
    if (ctx.camera) {
      ctx.camera.updateMatrixWorld();
      this.projView.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projView);
      this.frustumValid = true;
    } else this.frustumValid = false;
    this.colliderX = playerPos.x;
    this.colliderZ = playerPos.z;

    this.populate(safeDt, playerPos.x, playerPos.z, ctx);
    const wet = THREE.MathUtils.clamp(ctx.grip, 0.4, 1);
    const weatherSpeed = 0.7 + 0.3 * wet;

    // Zebra crossings with someone on them or waiting at the kerb to step on (the highway code:
    // a driver gives way to a pedestrian on or entering the crossing). Only the crossings round
    // the mover, where cars are.
    this.busyZebras.length = 0;
    this.zebrasNear = 0;
    this.zebraYielding = 0;
    const crossers = ctx.crossers ?? [];
    for (const c of PEDESTRIAN_CROSSINGS) {
      if (Math.abs(c.x - playerPos.x) > this.ringRadius + 50 || Math.abs(c.z - playerPos.z) > this.ringRadius + 50) continue;
      this.zebrasNear++;
      const reach = c.roadWidth / 2 + 2.2;
      const onIt = (x: number, z: number, kerb: number): boolean => {
        const dx = x - c.x;
        const dz = z - c.z;
        return Math.abs(dx * c.ux + dz * c.uz) < 2.2 && Math.abs(dx * c.uz - dz * c.ux) < kerb;
      };
      let busy = false;
      for (const w of crossers) if (onIt(w.x, w.z, reach)) { busy = true; break; }
      // The player on foot: only once on the stripes (nobody can tell they mean to cross)
      if (!busy && this.player?.kind === 'foot' && onIt(playerPos.x, playerPos.z, c.roadWidth / 2 + 0.3)) busy = true;
      if (busy) this.busyZebras.push(c);
    }

    // Where each car is relative to the junction ahead (read by the others' give-way checks)
    for (const car of this.cars) {
      const nose = car.distance + car.halfLength;
      car.next = null;
      car.toStop = Infinity;
      for (const pass of car.path.passes) {
        if (pass.dExit < car.distance - car.halfLength) {
          if (car.admitted === pass) car.admitted = null;
          continue;
        }
        car.next = pass;
        car.toStop = pass.dStop - nose;
        break;
      }
    }

    this.readPlayer(safeDt, gates);
    this.collectPassables(parked, walkers);
    const headwayFactor = 1 + (1 - wet) * 0.9;
    const maxBrake = MAX_BRAKE * Math.max(0.4, wet);

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      this.maintainPath(car);
      const fwdX = -Math.sin(car.heading);
      const fwdZ = -Math.cos(car.heading);
      const rightX = Math.cos(car.heading);
      const rightZ = -Math.sin(car.heading);

      // 1. Bends, junction curves, the end of the plan; drivers are slower on wet roads
      let targetSpeed = Math.min(car.cruiseSpeed * weatherSpeed, pathSpeedLimit(car.path, car.distance));
      let obstacleAhead = false;
      let playerAhead = false;

      // 1b. Give way at the junction ahead
      const beforeJunction = targetSpeed;
      targetSpeed = this.junctionLimit(car, i, safeDt, targetSpeed);
      const heldAtJunction = targetSpeed < beforeJunction - 0.5;
      if (heldAtJunction && car.toStop < 6) obstacleAhead = true;
      if (!heldAtJunction) car.waitTime = 0;

      // What is ahead in the lane sets how hard to brake (driving.ts): the most careful one wins
      let follow = Infinity;
      const heed = (gap: number, vLead: number, standstill: number): void => {
        const a = followAccel(car.currentSpeed, gap, vLead, car.temper, headwayFactor, standstill);
        if (a < follow) follow = a;
        if (gap < 10 && a < 0) obstacleAhead = true;
      };
      const keep = car.rider?.keep ?? 0;
      let sideTarget = keep;
      // Moving over the centre line or holding there
      let overtaking = false;
      let backUp = false;

      // 2. The player: followed like anyone else, braked for when they cut in or come head on
      const seen = this.meetPlayer(car, heed);
      playerAhead = seen.blocking;
      if (seen.evade) sideTarget = Math.max(keep, PASS_MAX_RIGHT);

      // 2b. People on foot: stop for anyone in the lane or about to walk into it
      for (const w of walkers) {
        if (Math.abs(w.x - car.x) > 32 || Math.abs(w.z - car.z) > 32) continue;
        if (!placeOnPath(car.path, car.distance, car.distance + 32, car.distance, w.x, w.z, 4.5, this.place)) continue;
        const { ahead, dx, dz } = this.place;
        const gap = ahead - car.halfLength - 0.3;
        if (gap < -0.5) continue;
        const wv = w.speed ?? 0;
        const wh = w.heading ?? 0;
        const vAlong = wv * (-Math.sin(wh) * dx - Math.cos(wh) * dz);
        const vSide = wv * (Math.sin(wh) * dz - Math.cos(wh) * dx);
        const off = this.place.side - car.sideOffset;
        const now = Math.abs(off) < car.halfWidth + 0.45;
        const soon = off * vSide < 0 && Math.abs(off) - Math.abs(vSide) * 1.6 < car.halfWidth + 0.45;
        if (now || soon) {
          // Someone walking along the edge is gone round when there is room (2d looks after them)
          if (!soon && this.goesRound(car, false, vAlong, vSide)) continue;
          heed(gap, Math.abs(vSide) < 0.5 ? Math.max(0, vAlong) : 0, 2.6);
        } else if (gap < 14 && Math.abs(off) < car.halfWidth + 1.3) {
          // Close beside the lane: ease off going past
          targetSpeed = Math.min(targetSpeed, 8);
        }
      }

      // 2b'. Give way at a zebra crossing someone is on or about to step onto
      let atZebra = false;
      for (const c of this.busyZebras) {
        const cx = c.x - car.x;
        const cz = c.z - car.z;
        const cAhead = cx * fwdX + cz * fwdZ - car.halfLength;
        // Already at or over the line: drive on through (stopping on the stripes helps nobody)
        if (cAhead < 1.5 || cAhead > 30) continue;
        // On this road (the crossing spans the carriageway the car is on, square to it)
        if (Math.abs(cx * rightX + cz * rightZ) > c.roadWidth / 2 + 1) continue;
        if (Math.abs(c.ux * fwdX + c.uz * fwdZ) < 0.7) continue;
        const room = cAhead - 2.8;
        // Too close to stop for someone who has only just come up to the kerb: on through
        if ((car.currentSpeed * car.currentSpeed) / (2 * maxBrake) > cAhead) continue;
        obstacleAhead = true;
        atZebra = true;
        if (room < 0.4) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, Math.sqrt(2 * 3.4 * room));
      }
      if (atZebra) {
        this.zebraYielding++;
        if (!this.zebraHeld.has(car)) {
          this.zebraHeld.add(car);
          this.zebraYieldedTotal++;
        }
      } else this.zebraHeld.delete(car);

      // 2c. Wait at the barrier of a closed level crossing
      let waitingAtGate = false;
      for (const g of gates) {
        const gx = g.x - car.x;
        const gz = g.z - car.z;
        const gAhead = gx * fwdX + gz * fwdZ - g.half - car.halfLength;
        const gSide = Math.abs(gx * rightX + gz * rightZ);
        if (gAhead >= -1.5 && gAhead <= 60 && gSide <= 12) waitingAtGate = true;
        if (gAhead < -1.5 || gAhead > 40 || gSide > 6) continue;
        obstacleAhead = true;
        if (gAhead < 2.2) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, Math.sqrt(2 * 2.6 * (gAhead - 2)));
      }

      // 2d. Go round what stands or crawls in the lane (the player's empty vehicles, a rider, someone
      // walking along the edge, a car with its hazard lights on), once the other lane is clear
      const pass = this.nextPassable(car);
      if (pass) {
        const { q, ahead, side, along } = pass;
        const gap = ahead - car.halfLength - q.halfLength;
        const need = car.halfWidth + q.halfWidth + q.clearance;
        const left = side - need;
        const right = side + need;
        let want = NaN;
        if (right <= PASS_MAX_RIGHT && right < -left) want = right;
        else if (left >= -PASS_MAX_LEFT) want = left;
        else if (right <= PASS_MAX_RIGHT) want = right;
        const alongside = gap < 0.4;
        const committed = car.sideOffset < -0.5 && want < 0 && car.sideOffset < want * 0.6;
        const passSpeed = q.still ? PASS_SPEED : Math.min(targetSpeed, along + 4.5);
        const blocked = Number.isNaN(want) || (want < -0.5 && !alongside && !committed && !this.roomToPass(car, i, q, gap, along, passSpeed));
        const overlaps = Math.abs(side - car.sideOffset) < car.halfWidth + q.halfWidth + 0.15;
        if (blocked) {
          if (gap > 0) heed(gap, Math.max(0, along), q.still ? PASS_WAIT_GAP : 2.5);
        } else {
          sideTarget = want;
          overtaking = want < -1.2;
          // Fast enough to move over in the room there is, never into its back
          if (overlaps && gap > 0) targetSpeed = Math.min(targetSpeed, Math.max(along, 0) + Math.max(1, gap / (Math.abs(want - car.sideOffset) / 1.4 + 0.3)));
          if (q.still) targetSpeed = Math.min(targetSpeed, PASS_SPEED);
          // Too close behind it to swing out: back up a little first
          if (q.still && overlaps && ahead > 0 && car.currentSpeed < 0.1 && gap < (car.reversing ? 4.6 : 2.6) && car.distance > car.halfLength + 6 && this.clearBehind(car, walkers)) backUp = true;
          if (alongside && ahead > 0 && Math.abs(car.sideOffset - want) > 0.45) targetSpeed = Math.min(targetSpeed, Math.max(1, along));
        }
      }

      // 3. The other drivers: keep a distance in time to the one ahead, round the bend too
      const range = 12 + car.currentSpeed * 3.2;
      for (let j = 0; j < this.cars.length; j++) {
        if (i === j) continue;
        const o = this.cars[j];
        if (Math.abs(o.x - car.x) > range || Math.abs(o.z - car.z) > range) continue;
        if (pass && pass.q.x === o.x && pass.q.z === o.z) continue; // being gone round
        if (!placeOnPath(car.path, car.distance, car.distance + range, car.distance, o.x, o.z, 5, this.place)) continue;
        const { ahead, side, dx, dz } = this.place;
        const cos = -Math.sin(o.heading) * dx - Math.cos(o.heading) * dz;
        const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
        // A car held at its own stop line pokes its nose out a little: it is not in the way
        const held = Math.abs(cos) < 0.8 && o.next !== null && o.admitted !== o.next;
        // A cyclist going our way is followed until there is room to pass with the metre to spare
        const air = o.rider && !car.rider && cos > 0.5 ? PASS_GAP_RIDER - 0.15 : 0.12;
        const reach = held ? 2.2 : car.halfWidth + o.halfWidth * Math.abs(cos) + o.halfLength * sin + air;
        const off = Math.abs(side - car.sideOffset);
        if (ahead < 0.5 || off > reach) continue;
        const dy = Math.abs(this.heightOf(o) - this.heightOf(car));
        if (dy > 2.5 && (Math.abs(cos) < 0.9 || dy > 2.5 + ahead * 0.22)) continue; // a road over or under ours
        if (cos < -0.3) {
          // Meeting on a narrow lane: both pull over to the right and slow down
          sideTarget = Math.max(sideTarget, Math.min(PASS_MAX_RIGHT, (reach - off) / 2 + 0.25));
          targetSpeed = Math.min(targetSpeed, 4.5);
        }
        if (cos < 0.85 && j > i && placeOnPath(o.path, o.distance, o.distance + 16, o.distance, car.x, car.z, 2.2, this.placeB) && this.placeB.ahead > 0.5) continue; // each sees the other ahead: the later one does not wait
        heed(Math.max(0.05, ahead - car.halfLength - o.halfLength * Math.abs(cos) - o.halfWidth * sin), Math.max(0, o.currentSpeed * cos), 2);
      }

      // 3b. A knock from the player: stop, hazard lights on, gather themselves
      if (car.shock > 0) {
        car.shock -= safeDt;
        targetSpeed = 0;
        obstacleAhead = true;
      }

      // 4. Pedals: comfortable most of the time, hard only when it has to be, never in an instant
      let wantAccel = Math.min(cruiseAccel(car.currentSpeed, targetSpeed, car.temper), follow);
      wantAccel = Math.max(car.rider ? -Math.min(4, maxBrake) : -maxBrake, car.rider ? Math.min(0.9, wantAccel) : wantAccel);
      const ease = wantAccel < car.accel ? (wantAccel < -5 ? 45 : 22) : car.accel < 0 ? 18 : 5;
      car.accel += THREE.MathUtils.clamp(wantAccel - car.accel, -ease * safeDt, ease * safeDt);
      // Standing, or touching the player: the car does not creep
      if (seen.contact || (car.currentSpeed < 0.05 && wantAccel <= 0.02)) {
        car.currentSpeed = 0;
        car.accel = 0;
      } else car.currentSpeed = Math.max(0, car.currentSpeed + car.accel * safeDt);
      car.isBraking = car.accel < -0.9 || (obstacleAhead && car.currentSpeed < 0.6);
      if (car.currentSpeed < 0.3 && !playerAhead && !waitingAtGate) car.stillTime += safeDt;
      else car.stillTime = 0;

      // 4a. Frightened by the player: lights, and the horn by day
      car.fright = Math.max(0, car.fright - safeDt);
      if (seen.danger && car.fright <= 0) {
        car.fright = 6;
        car.flashLeft = FLASH_BURST;
        if (!car.rider && (!this.night || seen.headOn)) this.honk(car.x, car.z, car.hornPitch, seen.headOn);
      }

      // 4b. Ease sideways toward the passing line; a standing car cannot move sideways
      const sideWant = THREE.MathUtils.clamp((sideTarget - car.sideOffset) * 1.8, -0.55 * car.currentSpeed, 0.55 * car.currentSpeed);
      const sideCap = 2.2;
      car.sideVel += (THREE.MathUtils.clamp(sideWant, -sideCap, sideCap) - car.sideVel) * Math.min(1, safeDt * 5);
      car.sideOffset += car.sideVel * safeDt;
      if (sideTarget === 0 && Math.abs(car.sideOffset) < 0.01 && Math.abs(car.sideVel) < 0.01) {
        car.sideOffset = 0;
        car.sideVel = 0;
      }

      // 5. Advance along the path
      car.reversing = backUp && car.shock <= 0;
      if (car.reversing) {
        car.currentSpeed = 0;
        car.accel = 0;
        car.isBraking = false;
        car.distance -= 1.1 * safeDt;
      }
      car.distance = Math.min(car.distance + car.currentSpeed * safeDt, car.path.cum[car.path.cum.length - 1]);

      // 6. Where it is; drawn only if it can be seen
      this.updateFootprint(car);
      this.updateDetail(car, viewPos, cullDistance);
      if (car.rider) this.ride(car, car.rider, safeDt);
      if (car.root.visible) this.placeBody(car, safeDt, false);

      // 7. Held up by the player for no reason: wait a moment (some longer than others), then protest
      if (!car.rider && playerAhead && !waitingAtGate && !atZebra && !heldAtJunction && !this.playerExcused && car.currentSpeed < 1.5) {
        car.blockedTime += safeDt;
        car.nextProtest -= safeDt;
        if (car.nextProtest <= 0) {
          car.flashLeft = FLASH_BURST;
          const fedUp = car.blockedTime > car.temper.patience + 8;
          if (!this.night || fedUp) this.honk(car.x, car.z, car.hornPitch, fedUp && Math.random() < 0.5);
          car.nextProtest = 2.5 + car.temper.patience * (0.4 + Math.random() * 0.8);
        }
      } else if (!playerAhead && car.blockedTime > 0) {
        car.blockedTime = 0;
        car.nextProtest = car.temper.patience * (0.8 + Math.random() * 0.4) + (this.player?.kind === 'foot' ? 1.5 : 0);
      }

      // 7b. Indicators: before and through a turn, pulling out round something and back in
      const turning = car.next && (car.toStop < 12 + car.currentSpeed * 2.5 || car.admitted === car.next) ? car.next.turn : 0;
      const hazards = car.shock > 0;
      const lit = car.root.visible && (this.clock + car.hornPitch * 3) % 0.72 < 0.38 && Math.hypot(car.x - viewPos.x, car.z - viewPos.z) < SIGNAL_DISTANCE;
      const left = turning === -1 || turning === 2 || (overtaking && car.sideOffset > sideTarget * 0.8);
      const rightOn = turning === 1 || (sideTarget === 0 && car.sideOffset < -1);
      this.setSignals(car, lit && (hazards || left), lit && (hazards || (rightOn && !left)), car.root.visible && car.isBraking && Math.hypot(car.x - viewPos.x, car.z - viewPos.z) < SIGNAL_DISTANCE);
      car.flashLeft = Math.max(0, car.flashLeft - safeDt);
      const flashing = car.flashLeft > 0 && flashOn(car.flashLeft);
      for (const sprite of car.flashSprites) sprite.visible = flashing;

      if (!car.nightGlowMesh) continue;
      const glowMat = car.nightGlowMesh.material as THREE.MeshBasicMaterial;
      const glowOn = isNight || flashing;
      glowMat.opacity = flashing ? (isNight ? 1.0 : 0.55) : isNight ? GLOW_OPACITY : 0.0;
      car.nightGlowMesh.visible = glowOn;
      if (glowOn && car.root.visible) this.fitGlowToGround(car);
    }
  }

  private honk(x: number, z: number, pitch: number, long: boolean): void {
    this.stats.honks++;
    this.onHonk?.(x, z, pitch, long);
  }

  private setSignals(car: TrafficCar, left: boolean, right: boolean, brake: boolean): void {
    for (const sprite of car.blinkers[0]) sprite.visible = left;
    for (const sprite of car.blinkers[1]) sprite.visible = right;
    for (const sprite of car.brakeSprites) sprite.visible = brake;
  }

  /** What every driver can see about the player this frame, and who they have just hit. */
  private readPlayer(dt: number, gates: ReadonlyArray<{ x: number; z: number; half: number }>): void {
    const p = this.player;
    this.playerExcused = false;
    if (!p) {
      this.playerStill = 0;
      return;
    }
    // Standing here, not where a jump took them from
    const moved = Math.hypot(p.x - this.playerAtX, p.z - this.playerAtZ) > 3;
    this.playerAtX = p.x;
    this.playerAtZ = p.z;
    this.playerStill = Math.hypot(p.vx, p.vz) < 0.6 && !moved ? this.playerStill + dt : 0;
    const fx = -Math.sin(p.heading);
    const fz = -Math.cos(p.heading);
    const inFront = (x: number, z: number, reach: number, side: number): boolean => {
      const a = (x - p.x) * fx + (z - p.z) * fz;
      return a > 0 && a < reach && Math.abs((x - p.x) * -fz + (z - p.z) * fx) < side;
    };
    if (p.kind !== 'foot') {
      for (const g of gates) if (inFront(g.x, g.z, g.half + 25, 7)) this.playerExcused = true;
      for (const c of this.busyZebras) if (inFront(c.x, c.z, 14, c.roadWidth)) this.playerExcused = true;
      for (const o of this.cars) if (o.currentSpeed < 1.5 && inFront(o.x, o.z, 11, 2.2) && -Math.sin(o.heading) * fx - Math.cos(o.heading) * fz > 0.5) this.playerExcused = true;
    }
    if (p.impact > 0.05 && p.kind !== 'foot') {
      let hit: TrafficCar | null = null;
      let near = 0.9;
      for (const o of this.cars) {
        if (Math.abs(o.x - p.x) > 8 || Math.abs(o.z - p.z) > 8) continue;
        const d = this.separation(o, p);
        if (d < near && Math.abs(this.heightOf(o) - p.y) < 2.5) {
          near = d;
          hit = o;
        }
      }
      if (hit) {
        if (hit.shock <= 0 && !hit.rider) this.honk(hit.x, hit.z, hit.hornPitch, true);
        hit.shock = Math.max(hit.shock, 3.5 + p.impact * 5);
        hit.fright = 6;
      }
    }
  }

  /** Air between a car's body and someone else's (m, negative when they overlap), in the car's frame. */
  private separation(car: TrafficCar, u: RoadUser): number {
    const fx = -Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const cos = Math.abs(Math.cos(u.heading - car.heading));
    const sin = Math.abs(Math.sin(u.heading - car.heading));
    const a = Math.abs((u.x - car.x) * fx + (u.z - car.z) * fz) - car.halfLength - u.halfLength * cos - u.halfWidth * sin;
    const s = Math.abs((u.x - car.x) * -fz + (u.z - car.z) * fx) - car.halfWidth - u.halfWidth * cos - u.halfLength * sin;
    return Math.max(a, s);
  }

  private readonly seen = { blocking: false, evade: false, danger: false, headOn: false, contact: false };

  /** How the player matters to this driver: someone to follow, brake for, keep clear of or stop at. */
  private meetPlayer(car: TrafficCar, heed: (gap: number, vLead: number, standstill: number) => void): typeof this.seen {
    const out = this.seen;
    out.blocking = out.evade = out.danger = out.headOn = out.contact = false;
    const p = this.player;
    if (!p || Math.abs(p.x - car.x) > 75 || Math.abs(p.z - car.z) > 75) return out;
    const range = 12 + car.currentSpeed * 5;
    if (!placeOnPath(car.path, car.distance - car.halfLength, car.distance + range, car.distance, p.x, p.z, 14, this.place)) return out;
    const { ahead, side, dx, dz } = this.place;
    if (ahead < 0.5 || Math.abs(this.heightOf(car) - p.y) > 2.5) return out;
    const cos = -Math.sin(p.heading) * dx - Math.cos(p.heading) * dz;
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    const reach = car.halfWidth + p.halfWidth * Math.abs(cos) + p.halfLength * sin;
    const gap = ahead - car.halfLength - p.halfLength * Math.abs(cos) - p.halfWidth * sin;
    const vAlong = p.vx * dx + p.vz * dz;
    const vSide = p.vx * -dz + p.vz * dx;
    const speed = Math.hypot(p.vx, p.vz);
    const off = side - car.sideOffset;
    const margin = p.kind === 'foot' ? 0.5 : 0.25;
    const inLane = Math.abs(off) < reach + margin;
    // Cutting in or crossing: in our way by the time we could be there
    const arrive = THREE.MathUtils.clamp(gap / Math.max(1, car.currentSpeed), 0.4, 1.6);
    const crossing = !inLane && off * vSide < 0 && Math.abs(vSide) > 0.7 && Math.abs(off) - Math.abs(vSide) * arrive < reach + margin;
    if (!inLane && !crossing) return out;
    out.contact = inLane && gap < 0.15 && this.separation(car, p) < 0.15;
    const close = car.currentSpeed - vAlong;
    const standing = speed < 0.6;
    // Someone to go round: the passing (2d) looks after the distance
    const round = inLane && this.playerListed !== null && this.goesRound(car, this.playerListed.still, vAlong, vSide);
    if (!round) heed(Math.max(0.05, gap), vAlong, p.kind === 'foot' ? 3 : standing && !this.playerExcused ? PASS_WAIT_GAP - 1 : 2.2);
    out.headOn = vAlong < -2 && cos < -0.5 && p.kind !== 'foot';
    out.evade = out.headOn && gap < 60;
    out.danger = car.currentSpeed > 3 && close > 2 && gap / close < (out.headOn ? 2.6 : 1.1) && !standing;
    out.blocking = inLane && gap < 9 && speed < 2;
    return out;
  }

  /** Everything drivers go round this frame. */
  private collectPassables(parked: readonly THREE.Vector3[], walkers: ReadonlyArray<{ readonly x: number; readonly z: number; readonly heading?: number; readonly speed?: number }>): void {
    const list = this.passables;
    list.length = 0;
    this.playerListed = null;
    for (const v of parked) list.push({ x: v.x, z: v.z, heading: NaN, vx: 0, vz: 0, halfLength: PARKED_HALF_LENGTH, halfWidth: PARKED_HALF_WIDTH, clearance: PASS_GAP, still: true });
    const p = this.player;
    if (p) {
      const speed = Math.hypot(p.vx, p.vz);
      // A rider going slower than the traffic; anyone who has stood in the road for a while
      if (p.kind === 'bike' && speed > 0.6 && speed < 8) this.playerListed = { ...p, clearance: PASS_GAP_RIDER, still: false };
      else if (this.playerStill > 7 && !this.playerExcused) this.playerListed = { ...p, clearance: p.kind === 'car' ? PASS_GAP : PASS_GAP_RIDER, still: true };
      if (this.playerListed) list.push(this.playerListed);
    }
    for (const w of walkers) {
      const v = w.speed ?? 0;
      const h = w.heading ?? 0;
      list.push({ x: w.x, z: w.z, heading: h, vx: -Math.sin(h) * v, vz: -Math.cos(h) * v, halfLength: 0.3, halfWidth: 0.3, clearance: PASS_GAP_WALKER, still: false });
    }
    for (const o of this.cars) {
      if (o.rider && o.currentSpeed > 0.6) {
        list.push({ x: o.x, z: o.z, heading: o.heading, vx: -Math.sin(o.heading) * o.currentSpeed, vz: -Math.cos(o.heading) * o.currentSpeed, halfLength: o.halfLength, halfWidth: o.halfWidth, clearance: PASS_GAP_RIDER, still: false });
      } else if (o.shock > 1 && o.currentSpeed < 0.1) list.push({ x: o.x, z: o.z, heading: o.heading, vx: 0, vz: 0, halfLength: o.halfLength, halfWidth: o.halfWidth, clearance: PASS_GAP, still: true });
    }
  }

  /** Is this something to go round (standing, or going our way slowly enough), rather than to brake for? */
  private goesRound(car: TrafficCar, still: boolean, along: number, vSide: number): boolean {
    return still || (Math.abs(vSide) <= 0.5 && along >= -2 && along <= car.cruiseSpeed - 2.5);
  }

  /** The nearest thing in this car's lane to go round, and where it is against the lane. */
  private nextPassable(car: TrafficCar): { q: Passable; ahead: number; side: number; along: number } | null {
    let best: { q: Passable; ahead: number; side: number; along: number } | null = null;
    const range = 16 + car.currentSpeed * 2.5;
    for (const q of this.passables) {
      if (Math.abs(q.x - car.x) > range || Math.abs(q.z - car.z) > range) continue;
      if (q.x === car.x && q.z === car.z) continue; // itself, hazard lights on
      const back = car.halfLength + q.halfLength + 1.5;
      if (!placeOnPath(car.path, car.distance - back, car.distance + range, car.distance, q.x, q.z, 5, this.place)) continue;
      const { ahead, side, dx, dz } = this.place;
      if (best && ahead > best.ahead) continue;
      if (Math.abs(side) >= car.halfWidth + q.halfWidth + q.clearance) continue;
      const along = q.vx * dx + q.vz * dz;
      // Crossing the road or coming at us: braked for, not gone round
      // (Someone already beside us is cleared first, whatever speed they pick up)
      const beside = car.sideOffset < -0.3 && ahead < car.halfLength + q.halfLength + 1.5 && along > 0;
      if (!beside && !this.goesRound(car, q.still, along, q.vx * -dz + q.vz * dx)) continue;
      best = { q, ahead, side, along };
    }
    return best;
  }

  /** Room to back up a few metres: nobody close behind. */
  private clearBehind(car: TrafficCar, walkers: ReadonlyArray<{ readonly x: number; readonly z: number }>): boolean {
    const fx = -Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const near = (x: number, z: number, half: number): boolean => {
      const a = (x - car.x) * fx + (z - car.z) * fz + car.halfLength + half;
      return a > -1.6 && a < half + 1 && Math.abs((x - car.x) * -fz + (z - car.z) * fx) < car.halfWidth + 1;
    };
    for (const o of this.cars) if (o !== car && near(o.x, o.z, o.halfLength)) return false;
    for (const w of walkers) if (near(w.x, w.z, 0.3)) return false;
    return !this.player || !near(this.player.x, this.player.z, this.player.halfLength);
  }

  /** Is the other lane clear for as long as going round `q` takes (nobody coming, nobody passing us, road in view)? */
  private roomToPass(car: TrafficCar, i: number, q: Passable, gap: number, along: number, passSpeed: number): boolean {
    const faster = Math.max(1.5, passSpeed - Math.max(0, along));
    const time = (Math.max(0, gap) + 2 * (car.halfLength + q.halfLength) + 4) / faster;
    const way = passSpeed * time;
    if (!q.still) {
      // Not before a junction, a zebra or a bend it cannot see round
      if (car.next && car.toStop < way + 5) return false;
      samplePath(car.path, car.distance, sA);
      samplePath(car.path, car.distance + way * 0.5, sB);
      if (Math.abs(wrapAngle(sB.heading - sA.heading)) > 0.3) return false;
      samplePath(car.path, car.distance + way, sB);
      if (Math.abs(wrapAngle(sB.heading - sA.heading)) > 0.4) return false;
    }
    for (const g of this.closedGates) if (Math.hypot(g.x - car.x, g.z - car.z) < way + g.half + 10) return false;
    const fx = -Math.sin(car.heading);
    const fz = -Math.cos(car.heading);
    const clash = (x: number, z: number, vx: number, vz: number): boolean => {
      const a = (x - car.x) * fx + (z - car.z) * fz;
      const s = (x - car.x) * -fz + (z - car.z) * fx + car.sideOffset;
      if (s > -1 || s < -9) return false;
      const v = vx * fx + vz * fz;
      if (v < -0.5) return a > -4 && a < way - v * time + 8; // coming toward us
      return a > -14 && a < gap + 8; // beside us or overtaking us
    };
    for (let j = 0; j < this.cars.length; j++) {
      const o = this.cars[j];
      if (j !== i && clash(o.x, o.z, -Math.sin(o.heading) * Math.max(0.6, o.currentSpeed), -Math.cos(o.heading) * Math.max(0.6, o.currentSpeed))) return false;
    }
    const p = this.player;
    return !p || (p.x === q.x && p.z === q.z) || !clash(p.x, p.z, p.vx, p.vz);
  }

  /** x, z and heading from the two axles on the path (and the passing shift). */
  private updateFootprint(car: TrafficCar): void {
    const front = samplePath(car.path, car.distance + car.axleHalf, this.frontAxle);
    const rear = samplePath(car.path, car.distance - car.axleHalf, this.rearAxle);
    car.x = (front.x + rear.x) * 0.5;
    car.z = (front.z + rear.z) * 0.5;
    const dx = front.x - rear.x;
    const dz = front.z - rear.z;
    if (dx * dx + dz * dz > 1e-6) car.heading = Math.atan2(-dx, -dz);
    if (car.sideOffset !== 0) {
      const rx = Math.cos(car.heading);
      const rz = -Math.sin(car.heading);
      car.x += rx * car.sideOffset;
      car.z += rz * car.sideOffset;
      const speed = Math.max(car.currentSpeed, 1.5);
      const vx = -Math.sin(car.heading) * speed + rx * car.sideVel;
      const vz = -Math.cos(car.heading) * speed + rz * car.sideVel;
      car.heading = Math.atan2(-vx, -vz);
    }
  }

  /**
   * The body's pose on its four wheels: each tyre's contact on the ground the player's car uses
   * (getWheelSurfaceY: bridge decks, the dam crest, the corridor's bed, kerbs, islands), the
   * plane through them, lifted so no tyre sinks into a higher one. Writes the orientation to `q`
   * and the plane's normal to `n`; returns the root's height.
   */
  private computePose(car: TrafficCar, q: THREE.Quaternion, n: THREE.Vector3): number {
    const fwdX = -Math.sin(car.heading);
    const fwdZ = -Math.cos(car.heading);
    const rightX = Math.cos(car.heading);
    const rightZ = -Math.sin(car.heading);
    // Distance ahead of the root of each axle (-z is forward), and the half track
    const af = -car.wheelFrontZ;
    const ar = -car.wheelRearZ;
    const w = car.wheelX;
    // On a deck only if its road runs along it: a road crossing under a viaduct stays on the ground
    const level = this.carLevel(car);
    const at = (a: number, b: number): number => getWheelSurfaceY(car.x + fwdX * a + rightX * b, car.z + fwdZ * a + rightZ * b, true, level);
    const yFL = at(af, -w);
    const yFR = at(af, w);
    const yRL = at(ar, -w);
    const yRR = at(ar, w);
    const pitch = ((yFL + yFR) - (yRL + yRR)) / 2 / (af - ar); // rise per metre forward
    const roll = w > 0 ? ((yFR + yRR) - (yFL + yRL)) / 2 / (2 * w) : 0; // rise per metre right (two wheels: none)
    const y0 = (yRL + yRR) / 2 - pitch * ar;
    // The plane cannot touch a twisted four (a kerb under one tyre): lift it to the highest
    let lift = 0;
    for (const [a, b, yw] of [[af, -w, yFL], [af, w, yFR], [ar, -w, yRL], [ar, w, yRR]] as const) lift = Math.max(lift, yw - (y0 + pitch * a + roll * b));
    n.set(-(pitch * fwdX + roll * rightX), 1, -(pitch * fwdZ + roll * rightZ)).normalize();
    this.tiltQuat.setFromUnitVectors(this.worldUp, n);
    this.yawQuat.setFromAxisAngle(this.worldUp, car.heading);
    q.copy(this.tiltQuat).multiply(this.yawQuat);
    // The tilt moves each wheel's contact a little off the plane's height: correct the root so
    // the wheels end on it (the lowest correction keeps every tyre on or above its ground)
    let fix = -Infinity;
    for (const [lz, b] of [[car.wheelFrontZ, -w], [car.wheelFrontZ, w], [car.wheelRearZ, -w], [car.wheelRearZ, w]] as const) {
      const p = this.wheelTmp.set(b, 0, lz).applyQuaternion(q);
      const a = -lz;
      const want = y0 + pitch * a + roll * b + lift;
      fix = Math.max(fix, want - (y0 + lift + p.y));
    }
    return y0 + lift + fix;
  }

  /**
   * The level the car drives on (getBridgeDeckHeight's `levelY`): the deck when it heads along one
   * (its road is the bridge's road), else the ground. A car follows its road, so this needs no
   * memory of the frame before, and a car spawned or drawn again gets it at once.
   */
  private carLevel(car: TrafficCar): number {
    return deckLevelAt(car.x, car.z, -Math.sin(car.heading), -Math.cos(car.heading));
  }

  /** The body on its four wheels (computePose), every frame it is drawn: no lag behind the ground. */
  private placeBody(car: TrafficCar, dt: number, snap: boolean): void {
    if (snap) this.updateFootprint(car);
    const y = this.computePose(car, car.root.quaternion, car.normal);
    car.root.position.set(car.x, y, car.z);
  }

  private fitGlowToGround(car: TrafficCar): void {
    const glow = car.nightGlowMesh;
    if (!glow) return;
    const reach = -glow.position.z;
    const fwdX = -Math.sin(car.heading);
    const fwdZ = -Math.cos(car.heading);
    const n = car.normal;
    const planeY = car.root.position.y - ((n.x * fwdX + n.z * fwdZ) / n.y) * reach;
    const groundY = getRoadSurfaceHeight(car.x + fwdX * reach, car.z + fwdZ * reach, car.root.position.y);
    const dy = THREE.MathUtils.clamp(groundY - planeY, -0.6, 0.6);
    glow.position.y = 0.06 + dy;
    glow.rotation.x = -Math.PI / 2 + Math.atan2(dy, GLOW_HALF_LENGTH);
  }

  /** Solid boxes of the cars near the mover (three along each body). Every mover collides with them. */
  public getDynamicColliders(): ColliderBox[] {
    const out = this.colliders;
    out.length = 0;
    let k = 0;
    for (const car of this.cars) {
      if (Math.abs(car.x - this.colliderX) > 250 || Math.abs(car.z - this.colliderZ) > 250) continue;
      const fwdX = -Math.sin(car.heading);
      const fwdZ = -Math.cos(car.heading);
      const cosH = Math.abs(fwdZ);
      const sinH = Math.abs(fwdX);
      const partHalf = car.halfLength / COLLIDER_PARTS;
      const extX = car.halfWidth * cosH + partHalf * sinH;
      const extZ = car.halfWidth * sinH + partHalf * cosH;
      for (let p = 0; p < COLLIDER_PARTS; p++) {
        const along = (2 * p + 1 - COLLIDER_PARTS) * partHalf;
        const cx = car.x + fwdX * along;
        const cz = car.z + fwdZ * along;
        const box = this.colliderPool[k++];
        box.minX = cx - extX;
        box.maxX = cx + extX;
        box.minZ = cz - extZ;
        box.maxZ = cz + extZ;
        box.label = car.label;
        out.push(box);
      }
    }
    return out;
  }
}
