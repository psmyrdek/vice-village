import * as THREE from 'three';
import { QUALITY } from '../quality';
import { TRAFFIC_CAR_SPECS, TrafficCarSpec, TrafficCarTemplate, buildTrafficCarTemplate } from './TrafficCarModels';
import { freezeStatic, skipMatricesWhileHidden } from './sceneGraph';
import {
  ColliderBox,
  WORLD_BOUNDS,
  deckLevelAt,
  getBridgeDeckHeight,
  getRoadSurfaceHeight,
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
  refreshLive,
  trafficGraph,
} from './trafficNetwork';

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

interface TrafficCar {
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
  nightGlowMesh: THREE.Mesh;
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
  /** The junction it has been let into (until its tail is out the far side). */
  admitted: JunctionPass | null;
  /** Next junction ahead and the distance from the nose to its stop line (this frame). */
  next: JunctionPass | null;
  toStop: number;
  /** Seconds waiting to be let into the junction ahead. */
  waitTime: number;
  /** Seconds standing still for anything but the player. */
  stillTime: number;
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
  /** The player is on foot (and is yielded to on a zebra like anyone else). */
  playerOnFoot?: boolean;
}

/** Spawn candidates: road pieces inside the ring, weighted by how many cars they carry. */
interface SpawnPiece {
  edge: TrafficEdge;
  s0: number;
  s1: number;
  w: number;
}

export interface TrafficStats {
  count: number;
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

/**
 * Simulates dense right-hand-lane village traffic across Zarzecze's road network
 * using 10 real-life 3D GLB car models.
 */
/** Driving around the player's parked vehicles. */
const PARKED_HALF_WIDTH = 1.0;
const PASS_GAP = 0.7; // m of air between the two bodies
const PASS_MAX_LEFT = 4.4; // as far as the middle of the opposite lane
const PASS_MAX_RIGHT = 1.0; // only a nudge toward the verge
const PASS_SPEED = 5.5; // m/s
const PASS_WAIT_DIST = 12; // m behind the parked vehicle while waiting to pull out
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
const LOOK_AHEAD = 70;

/**
 * NPC traffic on every road of the map: the Zarzecze core, the whole streamed basin (Tresna,
 * Oczków, Zadziele, Żywiec, Pietrzykowice) and the Przegibek corridor, one road graph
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
 * - The fleet is a fixed pool built at load (so its shaders are compiled with the rest): a phone
 *   has a smaller pool and ring, the density on the roads near the player is the same.
 */
export class TrafficSystem {
  public readonly group = new THREE.Group();

  private readonly pool: TrafficCar[] = [];
  /** Active cars (the ones driving). */
  private readonly cars: TrafficCar[] = [];
  private readonly templates = new Map<string, TrafficCarTemplate>();
  private readonly paintMats = new Map<number, THREE.MeshStandardMaterial>();
  private readonly trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.08 });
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
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private frustumValid = false;
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 3.2);
  private cullDistance = Infinity;
  private viewX = 0;
  private viewZ = 0;
  private stats = { spawned: 0, recycled: 0, forcedAdmits: 0 };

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
    for (let p = 0; p < FLEET * COLLIDER_PARTS; p++) this.colliderPool.push({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: 'Traffic' });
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
    grad.addColorStop(0.0, 'rgba(6, 10, 18, 0.72)');
    grad.addColorStop(0.55, 'rgba(6, 10, 18, 0.42)');
    grad.addColorStop(1.0, 'rgba(6, 10, 18, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    ctx.restore();
    return new THREE.CanvasTexture(canvas);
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
      paintMat = new THREE.MeshStandardMaterial({ color: paintColor, roughness: 0.42, metalness: 0.22 });
      this.paintMats.set(paintColor, paintMat);
    }
    const paint = new THREE.Mesh(template.paint, paintMat);
    const trim = new THREE.Mesh(template.trim, this.trimMat);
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

    return {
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
      shadowCasters: [paint, trim],
      lodLevel: -1,
      hornPitch: 0.86 + Math.random() * 0.3,
      admitted: null,
      next: null,
      toStop: Infinity,
      waitTime: 0,
      stillTime: 0,
    };
  }

  /** Every active traffic car's centre, heading, speed and half size (read-only; villagers deciding when to cross). */
  public getCarPoses(): ReadonlyArray<{ readonly x: number; readonly z: number; readonly heading: number; readonly currentSpeed: number; readonly halfLength: number; readonly halfWidth: number }> {
    return this.cars;
  }

  /** Debug API: where every traffic car is and which body type it has. */
  public debugCars(): Array<{ model: string; pos: [number, number, number]; headingDeg: number; speedKmh: number; road: string; waiting: boolean; drawn: boolean; wheelGap: number }> {
    return this.cars.map((car) => {
      // A hidden car's body is not placed (nothing draws it): measure the pose it would get
      const y = car.root.visible ? car.root.position.y : this.computePose(car, this.poseQuat, this.poseNormal);
      const q = car.root.visible ? car.root.quaternion : this.poseQuat;
      return {
        model: car.spec.id,
        pos: [car.x, y, car.z] as [number, number, number],
        headingDeg: (((car.heading * 180) / Math.PI) % 360 + 360) % 360,
        speedKmh: car.currentSpeed * 3.6,
        road: car.path.edge?.name ?? '',
        waiting: car.waitTime > 0.5,
        drawn: car.root.visible,
        wheelGap: Math.round(this.wheelGap(car, y, q) * 1000) / 1000,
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
      const inBasin = c.x >= WORLD_BOUNDS.minX && c.x <= WORLD_BOUNDS.maxX && c.z >= WORLD_BOUNDS.minZ && c.z <= WORLD_BOUNDS.maxZ;
      if (isBelowDam(c.x, c.z)) byArea.belowDam++;
      else if (!inBasin) byArea.corridor++;
      else if (Math.abs(c.x) < 1200 && Math.abs(c.z) < 1200) byArea.core++;
      else byArea.basin++;
      if (c.waitTime > 0.5) waiting++;
      maxWait = Math.max(maxWait, c.waitTime);
    }
    return {
      count: this.cars.length,
      desired: Math.round(this.desired * 10) / 10,
      cap: FLEET,
      ringRadius: Math.round(this.ringRadius),
      perKm: this.liveKm > 0 ? Math.round((this.cars.length / this.liveKm) * 100) / 100 : 0,
      liveKm: Math.round(this.liveKm * 10) / 10,
      byArea,
      waiting,
      spawned: this.stats.spawned,
      recycled: this.stats.recycled,
      forcedAdmits: this.stats.forcedAdmits,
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

  private updateDetail(car: TrafficCar, viewPos: THREE.Vector3, cullDistance: number): void {
    const dist = Math.hypot(car.x - viewPos.x, car.z - viewPos.z);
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
      if (!isEdgeLive(end.edge)) continue;
      const lane = laneOf(end.edge, end.atA);
      const dot = inLane.ex * lane.sx + inLane.ez * lane.sz;
      const cross = inLane.ex * lane.sz - inLane.ez * lane.sx;
      const turn = dot > 0.82 ? 0 : dot < -0.85 ? 2 : cross > 0 ? 1 : -1;
      const far = end.atA ? end.edge.b : end.edge.a;
      let w = Math.pow(end.edge.density, 0.7) * (turn === 0 ? 2.6 : turn === 1 ? 1.2 : turn === -1 ? 1 : 0.05);
      if (far.ends.length === 1) w *= 0.25;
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
              buckets[Math.floor(d / 25)] += w;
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
    this.desired = want;
    let km = 0;
    let total = 0;
    for (const r of raw) {
      if (r.d > this.ringRadius) continue;
      km += (r.s1 - r.s0) / 1000;
      if (r.d < SPAWN_MIN) continue;
      total += r.w;
      pieces.push({ edge: r.edge, s0: r.s0, s1: r.s1, w: total });
    }
    this.liveKm = km;
    this.piecesWeight = total;
  }

  private trySpawn(moverX: number, moverZ: number, free: boolean): boolean {
    if (!this.pool.length || this.piecesWeight <= 0) return false;
    // A weighted road piece, a spot on it, a direction
    const r = Math.random() * this.piecesWeight;
    let lo = 0;
    let hi = this.pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.pieces[mid].w < r) lo = mid + 1;
      else hi = mid;
    }
    const piece = this.pieces[lo];
    const e = piece.edge;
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

    const car = this.pool.splice(Math.floor(Math.random() * this.pool.length), 1)[0];
    this.resetPath(car);
    const p = car.path;
    this.appendLane(p, lane, Math.max(0, sl - 10));
    if (p.xs.length < 2) {
      this.pool.push(car);
      return false;
    }
    p.edge = e;
    p.fwd = fwd;
    computeLimits(p, 0);
    car.distance = Math.min(sl, 10);
    car.active = true;
    car.cruiseSpeed = (8.5 + Math.random() * 3) * (e.rank >= 3 ? 1.25 : e.rank >= 2 ? 1.05 : 0.95);
    car.currentSpeed = Math.min(car.cruiseSpeed, pathSpeedLimit(p, car.distance)) * 0.8;
    car.admitted = null;
    car.next = null;
    car.toStop = Infinity;
    car.waitTime = 0;
    car.stillTime = 0;
    car.sideOffset = 0;
    car.sideVel = 0;
    car.blockedTime = 0;
    car.flashLeft = 0;
    car.lodLevel = -1;
    this.maintainPath(car);
    this.placeBody(car, 1, true);
    this.cars.push(car);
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
    car.nightGlowMesh.visible = false;
    this.pool.push(car);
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
      this.ringTimer = 0;
    }
    this.cutWindow = Math.max(0, this.cutWindow - dt);
    const free = this.cutWindow > 0 || ctx.masked;

    this.ringTimer -= dt;
    if (this.ringTimer <= 0) {
      this.ringTimer = 1;
      this.surveyRing(moverX, moverZ, hourlyTraffic(ctx.hour));
    }

    this.spawnTimer -= dt;
    if (this.spawnTimer > 0 && !free) return;
    this.spawnTimer = 0.25;

    // Recycle: far behind, stuck where nobody sees, or more than the hour calls for
    let surplus = this.cars.length - Math.round(this.desired) - 2;
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const d = Math.hypot(c.x - moverX, c.z - moverZ);
      const seen = this.inView(c.x, c.z, this.carLevel(c));
      if (seen && !free) continue;
      if (d > this.ringRadius + 80 || (c.path.stuckEnd && c.currentSpeed < 0.5) || c.stillTime > 40 || (surplus > 0 && d > 150)) {
        if (surplus > 0 && d <= this.ringRadius + 80) surplus--;
        this.recycle(i);
      }
    }
    const missing = Math.round(this.desired) - this.cars.length;
    let attempts = free ? Math.min(60, missing * 4) : Math.min(6, missing * 2);
    while (attempts-- > 0 && this.cars.length < Math.round(this.desired) && this.pool.length) this.trySpawn(moverX, moverZ, free);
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

  /** Speed allowed by the junction ahead: wait at the stop line until the way is clear. */
  private junctionLimit(car: TrafficCar, i: number, dt: number, target: number): number {
    const m = car.next;
    if (!m || car.admitted === m) return target;
    const toStop = car.toStop;
    if (toStop > 32) return target;
    let conflict = false;
    for (let j = 0; j < this.cars.length && !conflict; j++) {
      if (j === i) continue;
      const o = this.cars[j];
      if (o.admitted && o.admitted.node === m.node && !this.compatible(m, o.admitted)) conflict = true;
      else if (m.minor && o.next && o.next.node === m.node && o.admitted !== o.next && !o.next.minor && o.toStop < 30 && o.toStop > -2 && (o.currentSpeed > 1.5 || o.toStop < 8)) {
        if (!this.compatible(m, o.next)) conflict = true;
      }
    }
    if (conflict && car.waitTime > 14) {
      // Nobody moves (a jam the rules cannot settle): go, carefully
      conflict = false;
      this.stats.forcedAdmits++;
    }
    if (!conflict) {
      if (toStop < (m.minor ? 3.5 : 7)) {
        car.admitted = m;
        car.waitTime = 0;
        return target;
      }
      // A side road: slow to look before pulling out
      return m.minor ? Math.min(target, 4.2 + 0.45 * Math.max(0, toStop)) : target;
    }
    if (car.currentSpeed < 0.6) car.waitTime += dt;
    const room = Math.max(0, toStop - 0.6);
    return Math.min(target, Math.sqrt(2 * 3.4 * room));
  }

  // ------------------------------------------------------------------ frame

  /**
   * `parked` lists the player's vehicles left standing empty: traffic drives around them
   * (waiting behind only while oncoming traffic is in the way or there is no room), and
   * does not honk at a car nobody sits in. `gates` are closed level crossings: a car that has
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
    walkers: ReadonlyArray<{ readonly x: number; readonly z: number }> = [],
    ctx: TrafficContext = { hour: 12, masked: false, camera: null, grip: 1 }
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    this.closedGates = gates;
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
      if (!busy && ctx.playerOnFoot && onIt(playerPos.x, playerPos.z, c.roadWidth / 2 + 0.3)) busy = true;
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

      // 2. Yield to the player if directly ahead in the same lane
      const pdx = playerPos.x - car.x;
      const pdz = playerPos.z - car.z;
      const pAhead = pdx * fwdX + pdz * fwdZ;
      const pSide = Math.abs(pdx * rightX + pdz * rightZ);
      if (pAhead > 0 && pAhead < 14.5 && pSide < 2.55) {
        obstacleAhead = true;
        playerAhead = true;
        if (pAhead < 7.0) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, car.cruiseSpeed * ((pAhead - 7.0) / (14.5 - 7.0)));
      }

      // 2b. Stop for people on foot in the lane
      for (const w of walkers) {
        const wx = w.x - car.x;
        const wz = w.z - car.z;
        const wAhead = wx * fwdX + wz * fwdZ - car.halfLength;
        if (wAhead < -0.5 || wAhead > 16) continue;
        if (Math.abs(wx * rightX + wz * rightZ) > car.halfWidth + 0.3) continue;
        obstacleAhead = true;
        if (wAhead < 4.5) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, (car.cruiseSpeed * (wAhead - 4.5)) / 11.5);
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
        obstacleAhead = true;
        atZebra = true;
        const room = cAhead - 2.8;
        if (room < 0.8) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, Math.sqrt(2 * 4.5 * room));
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
        if (gAhead < -1.5 || gAhead > 16 || gSide > 6) continue;
        obstacleAhead = true;
        if (gAhead < 2.5) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, (car.cruiseSpeed * (gAhead - 2.5)) / 13.5);
      }

      // 2d. Drive around the player's empty vehicles standing in the lane
      let sideTarget = 0;
      const laneX = car.x - rightX * car.sideOffset;
      const laneZ = car.z - rightZ * car.sideOffset;
      let nearest = Infinity;
      for (const p of parked) {
        const qx = p.x - laneX;
        const qz = p.z - laneZ;
        const qAhead = qx * fwdX + qz * fwdZ;
        const qSide = qx * rightX + qz * rightZ;
        const need = car.halfWidth + PARKED_HALF_WIDTH + PASS_GAP;
        if (qAhead < -(car.halfLength + 4) || qAhead > 22 || qAhead > nearest) continue;
        if (Math.abs(qSide) >= need) continue;
        nearest = qAhead;
        const left = qSide - need;
        const right = qSide + need;
        let want = NaN;
        if (right <= PASS_MAX_RIGHT && right < -left) want = right;
        else if (left >= -PASS_MAX_LEFT) want = left;
        else if (right <= PASS_MAX_RIGHT) want = right;
        const alongside = qAhead < car.halfLength + 3.2;
        let blocked = Number.isNaN(want);
        if (!blocked && want < 0 && !alongside) {
          for (let j = 0; j < this.cars.length && !blocked; j++) {
            if (i === j) continue;
            const o = this.cars[j];
            if (-Math.sin(o.heading) * fwdX - Math.cos(o.heading) * fwdZ > -0.3) continue;
            const ox = o.x - laneX;
            const oz = o.z - laneZ;
            const oAhead = ox * fwdX + oz * fwdZ;
            const oSide = ox * rightX + oz * rightZ;
            if (oAhead > -4 && oAhead < qAhead + 45 && oSide < 0 && oSide > -8) blocked = true;
          }
        }
        if (blocked) {
          sideTarget = 0;
          if (qAhead > 0) {
            obstacleAhead = true;
            if (qAhead < PASS_WAIT_DIST) targetSpeed = 0;
            else targetSpeed = Math.min(targetSpeed, (car.cruiseSpeed * (qAhead - PASS_WAIT_DIST)) / 7.5);
          }
        } else {
          sideTarget = want;
          targetSpeed = Math.min(targetSpeed, PASS_SPEED);
          if (alongside && qAhead > 0 && Math.abs(car.sideOffset - want) > 0.45) targetSpeed = Math.min(targetSpeed, 1.0);
        }
      }

      // 3. Keep a gap to the car ahead (any road: positions, not paths)
      for (let j = 0; j < this.cars.length; j++) {
        if (i === j) continue;
        const other = this.cars[j];
        const odx = other.x - car.x;
        const odz = other.z - car.z;
        if (Math.abs(odx) > 16 || Math.abs(odz) > 16) continue;
        const oAhead = odx * fwdX + odz * fwdZ;
        const oSide = Math.abs(odx * rightX + odz * rightZ);
        if (oSide >= 2.2) continue;
        if (oAhead > 0.5 && oAhead < 14.5 && j > i) {
          // Two cars that each see the other ahead (nose to nose): the later one does not wait
          const ofX = -Math.sin(other.heading);
          const ofZ = -Math.cos(other.heading);
          const back = -(odx * ofX + odz * ofZ);
          const backSide = Math.abs(odx * Math.cos(other.heading) - odz * Math.sin(other.heading));
          if (back > 0.5 && back < 14.5 && backSide < 2.2) continue;
        }
        if (oAhead > 0.5 && oAhead < 14.5) {
          obstacleAhead = true;
          if (oAhead < 7.8) targetSpeed = 0;
          else targetSpeed = Math.min(targetSpeed, car.cruiseSpeed * ((oAhead - 7.8) / (14.5 - 7.8)));
        }
      }

      // 4. Smooth acceleration / braking
      const prevSpeed = car.currentSpeed;
      if (car.currentSpeed > targetSpeed) {
        const decel = obstacleAhead ? 13.5 : 7.5;
        car.currentSpeed = Math.max(targetSpeed, car.currentSpeed - decel * safeDt);
      } else {
        car.currentSpeed = Math.min(targetSpeed, car.currentSpeed + 5.2 * safeDt);
      }
      const decelerating = prevSpeed - car.currentSpeed > 0.03;
      car.isBraking = decelerating || (obstacleAhead && car.currentSpeed < 1.2);
      if (car.currentSpeed < 0.3 && !playerAhead && !waitingAtGate) car.stillTime += safeDt;
      else car.stillTime = 0;

      // 4b. Ease sideways toward the passing line; a standing car cannot move sideways
      const sideWant = THREE.MathUtils.clamp((sideTarget - car.sideOffset) * 1.8, -0.55 * car.currentSpeed, 0.55 * car.currentSpeed);
      car.sideVel += (sideWant - car.sideVel) * Math.min(1, safeDt * 5);
      car.sideOffset += car.sideVel * safeDt;
      if (sideTarget === 0 && Math.abs(car.sideOffset) < 0.01 && Math.abs(car.sideVel) < 0.01) {
        car.sideOffset = 0;
        car.sideVel = 0;
      }

      // 5. Advance along the path
      car.distance = Math.min(car.distance + car.currentSpeed * safeDt, car.path.cum[car.path.cum.length - 1]);

      // 6. Where it is; drawn only if it can be seen
      this.updateFootprint(car);
      this.updateDetail(car, viewPos, cullDistance);
      if (car.root.visible) this.placeBody(car, safeDt, false);

      // 7. Held up by the player: honk and flash after a moment, then keep protesting
      if (playerAhead && !waitingAtGate && car.currentSpeed < 1.5) {
        car.blockedTime += safeDt;
        car.nextProtest -= safeDt;
        if (car.nextProtest <= 0) {
          car.flashLeft = FLASH_BURST;
          this.onHonk?.(car.x, car.z, car.hornPitch, car.blockedTime > 7);
          car.nextProtest = 2.4 + Math.random() * 2.6;
        }
      } else if (car.blockedTime > 0) {
        car.blockedTime = 0;
        car.nextProtest = 1.2 + Math.random() * 1.6;
      }
      car.flashLeft = Math.max(0, car.flashLeft - safeDt);
      const flashing = car.flashLeft > 0 && flashOn(car.flashLeft);
      for (const sprite of car.flashSprites) sprite.visible = flashing;

      const glowMat = car.nightGlowMesh.material as THREE.MeshBasicMaterial;
      const glowOn = isNight || flashing;
      glowMat.opacity = flashing ? (isNight ? 1.0 : 0.55) : isNight ? GLOW_OPACITY : 0.0;
      car.nightGlowMesh.visible = glowOn;
      if (glowOn && car.root.visible) this.fitGlowToGround(car);
    }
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
    const roll = ((yFR + yRR) - (yFL + yRL)) / 2 / (2 * w); // rise per metre right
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
