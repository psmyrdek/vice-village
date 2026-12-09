import * as THREE from 'three';
import { QUALITY } from '../quality';
import { TRAFFIC_LOD_NAME, buildTrafficLod, trafficLodReady } from './TrafficLod';
import { freezeStatic, skipMatricesWhileHidden } from './sceneGraph';
import { assetUrl } from '../assetUrl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  ColliderBox,
  OSM_POLYLINES,
  OsmRoadPolyline,
  getRoadSurfaceHeight,
  getRoadSurfaceNormal,
  pointToSegmentDistance,
} from './mapData';

interface Waypoint {
  x: number;
  z: number;
}

interface TrafficRoute {
  id: string;
  name: string;
  points: Waypoint[];
  cumLengths: number[];
  totalLength: number;
  /** Curvature + braking speed limit (m/s) at each point. */
  speedLimits: number[];
}

interface RouteSample {
  x: number;
  z: number;
  heading: number;
}

interface RealCarCatalogEntry {
  id: string;
  label: string;
  url: string;
  targetLength: number;
  yawOffset: number;
  stripNodes?: string[];
  paintColors: number[];
  /** Headlight height above the road (m) for the flash glare; defaults to 0.68. */
  headlightY?: number;
  /**
   * Panel to add over the engine bay when the source model ships without a bonnet.
   * Measured on the finished template (metres, car centred, nose towards -Z).
   */
  bonnet?: { halfWidth: number; zFront: number; zBack: number; yFront: number; yBack: number; crown: number; color: number };
}

const REAL_CAR_CATALOG: RealCarCatalogEntry[] = [
  {
    id: 'vw-golf-5',
    label: 'VW Golf V',
    url: '/models/traffic/vw-golf-5.glb',
    targetLength: 4.2,
    yawOffset: -Math.PI / 2,
    // The export ships with its showroom set: eight lanterns standing ~2 m out from the car.
    // Left in, they inflate the bounding box and the car gets scaled down to toy size.
    stripNodes: [
      'Ground',
      'LanternGlass1',
      'LanternGlass2',
      'LanternGlass3',
      'LanternGlass4',
      'LanternGlass5',
      'LanternGlass6',
      'LanternGlass7',
      'LanternGlass8',
    ],
    paintColors: [0xdbe2ea, 0x1f2937, 0x991b1b, 0x1e3a5f, 0xf1f5f9],
  },
  {
    // "Volvo 240 styled sedan car" by Libau Media (sketchfab.com/robinmikart), CC-BY-4.0.
    // Cleaned copy: the file's second car, camera and light are removed and the body material
    // is renamed to `paint` so the per-car tint picks it up.
    id: 'volvo-240',
    label: 'Volvo 240',
    url: '/models/traffic/volvo-240.glb',
    targetLength: 4.79,
    yawOffset: Math.PI,
    paintColors: [0x5b1a1e, 0x1e3a5f, 0xd9d2bf, 0xe2e8f0, 0x1f3a2e],
  },
  {
    id: 'mercedes-g63',
    label: 'Mercedes-AMG G63',
    url: '/models/traffic/mercedes-g63.glb',
    targetLength: 4.85,
    yawOffset: Math.PI,
    headlightY: 0.98,
    paintColors: [0x11151c, 0xe5e7eb, 0x1f3a2e, 0x334155],
  },
  {
    id: 'xiaomi-su7',
    label: 'Xiaomi SU7 Max',
    url: '/models/traffic/xiaomi-su7.glb',
    targetLength: 4.92,
    yawOffset: Math.PI,
    paintColors: [0x38bdf8, 0x94a3b8, 0x1e293b, 0x0f766e],
  },
  {
    id: 'toyota-corolla-2014',
    label: 'Toyota Corolla 2014',
    url: '/models/traffic/toyota-corolla-2014.glb',
    targetLength: 4.61,
    yawOffset: Math.PI / 2,
    paintColors: [0x94a3b8, 0x1f2937, 0xe2e8f0, 0x1e3a5f, 0x7f1d1d],
  },
  {
    id: 'subaru-xv',
    label: 'Subaru XV',
    url: '/models/traffic/subaru-xv.glb',
    targetLength: 4.46,
    yawOffset: 0,
    headlightY: 0.8,
    paintColors: [0xe2e8f0, 0x334155, 0x1e3a5f, 0x991b1b, 0x475569],
  },
  {
    id: 'bmw-m2',
    label: 'BMW M2',
    url: '/models/traffic/bmw-m2.glb',
    targetLength: 4.58,
    yawOffset: Math.PI,
    paintColors: [0x1e3a5f, 0xdbe2ea, 0x1f2937, 0x991b1b, 0x475569],
  },
  {
    id: 'porsche-930',
    label: 'Porsche 911 (930)',
    url: '/models/traffic/porsche-930.glb',
    targetLength: 4.35,
    yawOffset: 0,
    stripNodes: ['Object_140', 'Object_76'],
    paintColors: [0x991b1b, 0xe2e8f0, 0x1f2937, 0x1e3a5f, 0x64748b],
  },
  {
    id: 'nissan-silvia-s15',
    label: 'Nissan Silvia S15',
    url: '/models/traffic/nissan-silvia-s15.glb',
    targetLength: 4.45,
    yawOffset: 0,
    paintColors: [0xe2e8f0, 0x1e3a5f, 0x991b1b, 0x374151],
    // The source file is a drift build with the bonnet taken off (engine bay exposed)
    bonnet: { halfWidth: 0.725, zFront: -1.98, zBack: -0.84, yFront: 0.545, yBack: 0.712, crown: 0.034, color: 0xe2e8f0 },
  },
];

interface LoadedTemplate {
  scene: THREE.Group;
  width: number;
  length: number;
}

interface TrafficCar {
  id: string;
  label: string;
  catalogEntry: RealCarCatalogEntry;
  paintColor: number;
  route: TrafficRoute;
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
  /** Smoothed terrain normal the body is tilted to. */
  normal: THREE.Vector3;
  isBraking: boolean;
  root: THREE.Group;
  modelHolder: THREE.Group;
  brakeLightMats: THREE.MeshStandardMaterial[];
  headlightMats: THREE.MeshStandardMaterial[];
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
  /** Rate of change of `sideOffset` (m/s). */
  sideVel: number;
  /** The loaded model's full-detail parts and its decimated stand-in (see updateDetail). */
  fullMeshes: THREE.Object3D[];
  lodMesh: THREE.Object3D | null;
  /** 0 full, 1 decimated, 2 decimated without shadow, 3 not drawn; -1 = not decided yet. */
  lodLevel: number;
}

/**
 * Builds a closed polyline loop with rounded corners so traffic cars smoothly
 * carve intersections and U-turns instead of snapping 90°/180°.
 */
function buildRoundedLoop(
  id: string,
  name: string,
  corners: Waypoint[],
  cornerRadius = 5.0,
  arcSteps = 5
): TrafficRoute {
  const n = corners.length;
  const points: Waypoint[] = [];

  for (let i = 0; i < n; i++) {
    const prev = corners[(i - 1 + n) % n];
    const curr = corners[i];
    const next = corners[(i + 1) % n];

    const vInX = curr.x - prev.x;
    const vInZ = curr.z - prev.z;
    const lenIn = Math.hypot(vInX, vInZ) || 1;

    const vOutX = next.x - curr.x;
    const vOutZ = next.z - curr.z;
    const lenOut = Math.hypot(vOutX, vOutZ) || 1;

    // Gentle bends get a longer blend (inner cut stays ~0.5 m) so cars needn't brake for them
    const cosTurn = (vInX * vOutX + vInZ * vOutZ) / (lenIn * lenOut);
    const sinHalfTurn = Math.sqrt(Math.max(0, (1 - cosTurn) * 0.5));
    const blend = Math.max(cornerRadius, Math.min(10, 1 / Math.max(sinHalfTurn, 1e-3)));
    const r = Math.min(blend, lenIn * 0.42, lenOut * 0.42);

    const startX = curr.x - (vInX / lenIn) * r;
    const startZ = curr.z - (vInZ / lenIn) * r;
    const endX = curr.x + (vOutX / lenOut) * r;
    const endZ = curr.z + (vOutZ / lenOut) * r;

    // Quadratic Bezier arc from start -> curr -> end
    for (let s = 0; s <= arcSteps; s++) {
      const t = s / arcSteps;
      const omt = 1 - t;
      const px = omt * omt * startX + 2 * omt * t * curr.x + t * t * endX;
      const pz = omt * omt * startZ + 2 * omt * t * curr.z + t * t * endZ;

      const last = points[points.length - 1];
      if (!last || Math.hypot(px - last.x, pz - last.z) > 0.25) {
        points.push({ x: px, z: pz });
      }
    }
  }

  const cumLengths: number[] = [0];
  let totalLength = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    totalLength += Math.hypot(b.x - a.x, b.z - a.z);
    cumLengths.push(totalLength);
  }

  const route: TrafficRoute = { id, name, points, cumLengths, totalLength, speedLimits: [] };
  route.speedLimits = computeSpeedLimits(route);
  return route;
}

const MAX_LATERAL_ACCEL = 3.2; // m/s²
const PLANNED_DECEL = 3.8; // m/s²
const MIN_CORNER_SPEED = 2.2;

function computeSpeedLimits(route: TrafficRoute): number[] {
  const n = route.points.length;
  const limits: number[] = new Array(n);
  const a: RouteSample = { x: 0, z: 0, heading: 0 };
  const b: RouteSample = { x: 0, z: 0, heading: 0 };
  const win = 3;
  for (let i = 0; i < n; i++) {
    sampleRoute(route, route.cumLengths[i] - win, a);
    sampleRoute(route, route.cumLengths[i] + win, b);
    const curvature = Math.abs(wrapAngle(b.heading - a.heading)) / (2 * win);
    limits[i] =
      curvature > 1e-4
        ? Math.min(40, Math.max(MIN_CORNER_SPEED, Math.sqrt(MAX_LATERAL_ACCEL / curvature)))
        : 40;
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const next = (i + 1) % n;
      const seg = route.cumLengths[i + 1] - route.cumLengths[i];
      limits[i] = Math.min(
        limits[i],
        Math.sqrt(limits[next] * limits[next] + 2 * PLANNED_DECEL * seg)
      );
    }
  }
  return limits;
}

function routeSegmentAt(route: TrafficRoute, d: number): number {
  const cum = route.cumLengths;
  let lo = 0;
  let hi = route.points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= d) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function wrapDistance(route: TrafficRoute, distance: number): number {
  return ((distance % route.totalLength) + route.totalLength) % route.totalLength;
}

function sampleRoute(route: TrafficRoute, distance: number, out: RouteSample): RouteSample {
  const d = wrapDistance(route, distance);
  const pts = route.points;
  const cum = route.cumLengths;
  const lo = routeSegmentAt(route, d);

  const a = pts[lo];
  const b = pts[(lo + 1) % pts.length];
  const segLen = cum[lo + 1] - cum[lo] || 1;
  const t = (d - cum[lo]) / segLen;

  out.x = a.x + (b.x - a.x) * t;
  out.z = a.z + (b.z - a.z) * t;
  // Heading convention: 0 faces -Z, fwd = (-sin(h), -cos(h))
  out.heading = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  return out;
}

function routeSpeedLimit(route: TrafficRoute, distance: number): number {
  const d = wrapDistance(route, distance);
  const i = routeSegmentAt(route, d);
  const lims = route.speedLimits;
  const segLen = route.cumLengths[i + 1] - route.cumLengths[i] || 1;
  const t = (d - route.cumLengths[i]) / segLen;
  return lims[i] + (lims[(i + 1) % lims.length] - lims[i]) * t;
}

function pointAlong(pts: Array<[number, number]>, len: number): [number, number] {
  let left = len;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const seg = Math.hypot(x1 - x0, z1 - z0);
    if (seg >= left && seg > 0) {
      const t = left / seg;
      return [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
    }
    left -= seg;
  }
  return pts[pts.length - 1];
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

export class TrafficSystem {
  public readonly group = new THREE.Group();

  private readonly routes: TrafficRoute[] = [];
  private readonly cars: TrafficCar[] = [];
  private readonly templates = new Map<string, LoadedTemplate>();
  private readonly envMap: THREE.Texture | null;
  private readonly renderer: THREE.WebGLRenderer | null;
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

  // Per-frame scratch (no allocations in update)
  private readonly frontAxle: RouteSample = { x: 0, z: 0, heading: 0 };
  private readonly rearAxle: RouteSample = { x: 0, z: 0, heading: 0 };
  private readonly targetNormal = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly tiltQuat = new THREE.Quaternion();
  private readonly yawQuat = new THREE.Quaternion();
  private readonly colliders: ColliderBox[] = [];

  constructor(renderer?: THREE.WebGLRenderer) {
    this.renderer = renderer ?? null;
    this.envMap = renderer ? this.createOutdoorEnvMap(renderer) : null;
    this.shadowTex = this.createContactShadowTexture();
    this.routes = this.createRoutes();
    this.spawnVehicles();
    this.loadCarFleet();
  }

  private createOutdoorEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    const W = 256;
    const H = 128;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.52);
    sky.addColorStop(0.0, '#1e3a5f');
    sky.addColorStop(0.5, '#4b749f');
    sky.addColorStop(0.88, '#9ab5cc');
    sky.addColorStop(1.0, '#bccad6');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H * 0.52);

    const sunGrad = ctx.createRadialGradient(74, 28, 1, 74, 28, 18);
    sunGrad.addColorStop(0.0, 'rgba(255, 250, 232, 0.65)');
    sunGrad.addColorStop(1.0, 'rgba(255, 246, 214, 0.0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(50, 6, 48, 48);

    const ground = ctx.createLinearGradient(0, H * 0.5, 0, H);
    ground.addColorStop(0.0, '#2c3a2e');
    ground.addColorStop(0.45, '#171d1b');
    ground.addColorStop(1.0, '#0b0e11');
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
    return envRT.texture;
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

  private createRoutes(): TrafficRoute[] {
    const polylineLength = (poly: OsmRoadPolyline): number => {
      let total = 0;
      for (let i = 0; i < poly.points.length - 1; i++) {
        const [x1, z1] = poly.points[i];
        const [x2, z2] = poly.points[i + 1];
        total += Math.hypot(x2 - x1, z2 - z1);
      }
      return total;
    };

    const usedIds = new Set<string>();

    const chainStreet = (start: OsmRoadPolyline): Array<[number, number]> => {
      const pts = start.points.slice();
      const near = (p: [number, number], q: [number, number]) =>
        Math.hypot(p[0] - q[0], p[1] - q[1]) < 1.5;
      let extended = true;
      while (extended) {
        extended = false;
        for (const other of OSM_POLYLINES) {
          if (usedIds.has(other.id) || other.name !== start.name || other.points.length < 2) continue;
          const head = pts[0];
          const tail = pts[pts.length - 1];
          const oa = other.points[0];
          const ob = other.points[other.points.length - 1];
          if (near(tail, oa)) pts.push(...other.points.slice(1));
          else if (near(tail, ob)) pts.push(...other.points.slice(0, -1).reverse());
          else if (near(head, ob)) pts.unshift(...other.points.slice(0, -1));
          else if (near(head, oa)) pts.unshift(...other.points.slice(1).reverse());
          else continue;
          usedIds.add(other.id);
          extended = true;
        }
      }
      return pts;
    };

    const distToRoadEdge = (road: OsmRoadPolyline, x: number, z: number): number => {
      let best = Infinity;
      for (let i = 0; i < road.points.length - 1; i++) {
        const [x1, z1] = road.points[i];
        const [x2, z2] = road.points[i + 1];
        best = Math.min(best, pointToSegmentDistance(x, z, x1, z1, x2, z2));
      }
      return best - road.width * 0.5;
    };

    const uTurnSetback = (name: string, pts: Array<[number, number]>, clearance: number): number => {
      const [x0, z0] = pts[0];
      const crossing = OSM_POLYLINES.filter(
        (other) => other.name !== name && distToRoadEdge(other, x0, z0) < 0.5
      );
      let along = clearance;
      while (along < 25) {
        const [x, z] = pointAlong(pts, along);
        if (crossing.every((other) => distToRoadEdge(other, x, z) >= clearance)) break;
        along += 0.5;
      }
      return along;
    };

    const trimStart = (pts: Array<[number, number]>, len: number): void => {
      let left = len;
      while (pts.length > 2) {
        const [x0, z0] = pts[0];
        const [x1, z1] = pts[1];
        const seg = Math.hypot(x1 - x0, z1 - z0);
        if (seg > left) {
          const t = left / seg;
          pts[0] = [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
          return;
        }
        left -= seg;
        pts.shift();
      }
    };

    const buildOutAndBackRoute = (poly: OsmRoadPolyline): TrafficRoute => {
      const street = chainStreet(poly);

      const turnClearance = 3.2;
      const trimHead = uTurnSetback(poly.name, street, turnClearance);
      street.reverse();
      const trimTail = uTurnSetback(poly.name, street, turnClearance);
      street.reverse();
      trimStart(street, trimHead);
      street.reverse();
      trimStart(street, trimTail);
      street.reverse();

      const clean: Array<[number, number]> = [];
      for (const pt of street) {
        const prev = clean[clean.length - 1];
        if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1.5) {
          clean.push(pt);
        }
      }
      const last = street[street.length - 1];
      if (clean.length > 1 && clean[clean.length - 1] !== last) clean[clean.length - 1] = last;

      const n = clean.length;
      const laneOffset = Math.min(2.1, Math.max(1.5, poly.width * 0.28));

      const tangents: Array<[number, number]> = [];
      for (let i = 0; i < n; i++) {
        let tx = 0;
        let tz = 0;
        if (i > 0) {
          const dx = clean[i][0] - clean[i - 1][0];
          const dz = clean[i][1] - clean[i - 1][1];
          const len = Math.hypot(dx, dz) || 1;
          tx += dx / len;
          tz += dz / len;
        }
        if (i < n - 1) {
          const dx = clean[i + 1][0] - clean[i][0];
          const dz = clean[i + 1][1] - clean[i][1];
          const len = Math.hypot(dx, dz) || 1;
          tx += dx / len;
          tz += dz / len;
        }
        const tLen = Math.hypot(tx, tz) || 1;
        tangents.push([tx / tLen, tz / tLen]);
      }

      const mitre = (i: number): number => {
        if (i === 0 || i === n - 1) return 1;
        const dx = clean[i][0] - clean[i - 1][0];
        const dz = clean[i][1] - clean[i - 1][1];
        const cosHalf = (dx * tangents[i][0] + dz * tangents[i][1]) / (Math.hypot(dx, dz) || 1);
        return 1 / Math.max(0.6, cosHalf);
      };

      const pushTurnaround = (corners: Waypoint[], idx: number, dirSign: number): void => {
        const [cx, cz] = clean[idx];
        const tx = tangents[idx][0] * dirSign;
        const tz = tangents[idx][1] * dirSign;
        const rx = -tz;
        const rz = tx;
        const steps = 8;
        for (let s = 0; s <= steps; s++) {
          const phi = (s / steps) * Math.PI;
          const c = Math.cos(phi) * laneOffset;
          const f = Math.sin(phi) * laneOffset;
          corners.push({ x: cx + rx * c + tx * f, z: cz + rz * c + tz * f });
        }
      };

      const corners: Waypoint[] = [];
      for (let i = 1; i < n - 1; i++) {
        const [px, pz] = clean[i];
        const [tx, tz] = tangents[i];
        const off = laneOffset * mitre(i);
        corners.push({ x: px - tz * off, z: pz + tx * off });
      }
      pushTurnaround(corners, n - 1, 1);

      for (let i = n - 2; i >= 1; i--) {
        const [px, pz] = clean[i];
        const [tx, tz] = tangents[i];
        const off = laneOffset * mitre(i);
        corners.push({ x: px + tz * off, z: pz - tx * off });
      }
      pushTurnaround(corners, 0, -1);

      return buildRoundedLoop(`osm_${poly.id}`, poly.name, corners, 2.8, 4);
    };

    const sortedPolys = OSM_POLYLINES.map((poly) => ({
      poly,
      length: polylineLength(poly),
    }))
      .filter((entry) => entry.poly.points.length >= 2 && entry.length >= 80)
      .sort((a, b) => b.length - a.length);

    const preferredKeywords = ['Beskidzka', 'Wyszyńskiego', 'Kopernika', 'Plażowa'];
    const routes: TrafficRoute[] = [];

    const addRoute = (poly: OsmRoadPolyline): void => {
      usedIds.add(poly.id);
      const r = buildOutAndBackRoute(poly);
      if (r.totalLength >= 120) {
        routes.push(r);
      }
    };

    for (const kw of preferredKeywords) {
      const match = sortedPolys.find(
        (entry) => !usedIds.has(entry.poly.id) && entry.poly.name.includes(kw)
      );
      if (match) addRoute(match.poly);
    }

    // Expand traffic across up to 9 village roads (main + busy secondary streets)
    for (const entry of sortedPolys) {
      if (routes.length >= 9) break;
      if (!usedIds.has(entry.poly.id) && entry.length >= 110) {
        addRoute(entry.poly);
      }
    }

    return routes;
  }

  private spawnVehicles(): void {
    if (this.routes.length === 0) return;

    let carCounter = 0;
    const sampleScratch: RouteSample = { x: 0, z: 0, heading: 0 };

    for (let rIdx = 0; rIdx < this.routes.length; rIdx++) {
      const route = this.routes[rIdx];
      // Dense village traffic: ~1 car per 135m of loop (clamped 2..7 per road -> ~28-34 total cars)
      const isPrimary = rIdx < 4;
      const densityDivisor = isPrimary ? 115 : 155;
      const count = THREE.MathUtils.clamp(
        Math.round(route.totalLength / densityDivisor),
        2,
        isPrimary ? 7 : 4
      );

      for (let k = 0; k < count; k++) {
        const frac = (k + 0.35 + ((carCounter * 0.13) % 0.25)) / count;
        let startDist = (frac % 1) * route.totalLength;

        // Avoid spawning right on top of the player's starting point near (0, 0) on Beskidzka
        sampleRoute(route, startDist, sampleScratch);
        if (Math.hypot(sampleScratch.x, sampleScratch.z) < 22) {
          startDist = wrapDistance(route, startDist + 32);
        }

        const catalogEntry = REAL_CAR_CATALOG[carCounter % REAL_CAR_CATALOG.length];
        const colorIdx = Math.floor(carCounter / REAL_CAR_CATALOG.length) % catalogEntry.paintColors.length;
        const paintColor = catalogEntry.paintColors[colorIdx];
        const cruiseSpeed = 10.6 + ((carCounter * 1.37) % 4.6); // ~38 to 55 km/h

        const car = this.createCarContainer(
          `traffic_${carCounter}`,
          catalogEntry,
          paintColor,
          route,
          startDist,
          cruiseSpeed
        );

        this.updatePose(car, 1, true);
        this.cars.push(car);
        this.group.add(car.root);
        for (let p = 0; p < COLLIDER_PARTS; p++) {
          this.colliders.push({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: car.label });
        }
        carCounter++;
      }
    }
  }

  private createCarContainer(
    id: string,
    catalogEntry: RealCarCatalogEntry,
    paintColor: number,
    route: TrafficRoute,
    startDist: number,
    cruiseSpeed: number
  ): TrafficCar {
    const root = new THREE.Group();
    skipMatricesWhileHidden(root); // culled by distance in updateDetail()
    const modelHolder = new THREE.Group();
    root.add(modelHolder);

    const bodyWidth = 1.9;
    const bodyLength = catalogEntry.targetLength;

    // Ground contact shadow under each car
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyWidth * 1.25, bodyLength * 1.08),
      new THREE.MeshBasicMaterial({
        map: this.shadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.set(0, 0.025, 0);
    root.add(shadowPlane);

    // Subtle ground headlight cone visible at night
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
    const nightGlowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(bodyWidth * 2.9, GLOW_HALF_LENGTH * 2),
      nightGlowMat
    );
    nightGlowMesh.rotation.x = -Math.PI / 2;
    nightGlowMesh.visible = false;
    nightGlowMesh.position.set(0, 0.06, -bodyLength * 0.5 + 0.2 - GLOW_HALF_LENGTH);
    root.add(nightGlowMesh);

    const flashSprites: THREE.Sprite[] = [];
    for (const side of [-1, 1]) {
      const sprite = new THREE.Sprite(this.flashGlareMat);
      sprite.scale.setScalar(1.15);
      sprite.position.set(side * 0.62, catalogEntry.headlightY ?? 0.68, -bodyLength * 0.5 - 0.04);
      sprite.visible = false;
      root.add(sprite);
      flashSprites.push(sprite);
    }

    return {
      id,
      label: catalogEntry.label,
      catalogEntry,
      paintColor,
      route,
      distance: startDist,
      cruiseSpeed,
      currentSpeed: cruiseSpeed * 0.75,
      heading: 0,
      x: 0,
      z: 0,
      halfWidth: bodyWidth * 0.5 + 0.05,
      halfLength: bodyLength * 0.5 + 0.08,
      axleHalf: bodyLength * 0.3,
      normal: new THREE.Vector3(0, 1, 0),
      isBraking: false,
      root,
      modelHolder,
      brakeLightMats: [],
      headlightMats: [],
      nightGlowMesh,
      flashSprites,
      blockedTime: 0,
      nextProtest: 1.2 + Math.random() * 1.6,
      flashLeft: 0,
      sideOffset: 0,
      sideVel: 0,
      fullMeshes: [],
      lodMesh: null,
      lodLevel: -1,
      hornPitch: 0.86 + Math.random() * 0.3,
    };
  }

  private loadCarFleet(): void {
    const loader = new GLTFLoader();
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(assetUrl('draco/'));
    loader.setDRACOLoader(dracoLoader);
    loader.setMeshoptDecoder(MeshoptDecoder);

    for (const entry of REAL_CAR_CATALOG) {
      loader.load(
        assetUrl(entry.url),
        (gltf) => {
          // The distant mesh is cut from the loaded one, which needs the simplifier's wasm
          void trafficLodReady.then((canSimplify) => {
            const template = this.prepareTemplate(gltf.scene, entry);
            if (canSimplify) {
              const lod = buildTrafficLod(template.scene);
              if (lod) template.scene.add(lod);
            }
            this.templates.set(entry.id, template);
            this.uploadTextures(template.scene);

            // Populate all traffic cars using this model
            for (const car of this.cars) {
              if (car.catalogEntry.id === entry.id) {
                this.attachModelInstance(car, template);
              }
            }
          });
        },
        undefined,
        (err) => {
          console.warn(`Failed to load traffic model ${entry.id}:`, err);
        }
      );
    }
  }

  /**
   * Sends a model's textures to the GPU while the loading screen is still up. A car that
   * starts beyond the fog is not drawn, and three uploads a texture the first time it is
   * drawn: without this, each model's maps (decode + upload of several 1024 px images)
   * would land in whichever frame that model first drives into view.
   */
  private uploadTextures(root: THREE.Object3D): void {
    const renderer = this.renderer;
    if (!renderer) return;
    const done = new Set<THREE.Texture>();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        for (const value of Object.values(mat as unknown as Record<string, unknown>)) {
          if (value instanceof THREE.Texture && value.image && !done.has(value)) {
            done.add(value);
            renderer.initTexture(value);
          }
        }
      }
    });
  }

  private prepareTemplate(rawScene: THREE.Group, entry: RealCarCatalogEntry): LoadedTemplate {
    // Strip stray showroom floors / shadow planes / detached artifacts
    if (entry.stripNodes && entry.stripNodes.length > 0) {
      const stripSet = new Set(entry.stripNodes);
      const toRemove: THREE.Object3D[] = [];
      rawScene.traverse((obj) => {
        if (stripSet.has(obj.name)) toRemove.push(obj);
      });
      for (const obj of toRemove) {
        obj.parent?.remove(obj);
      }
    }

    // Rotate so the car faces -Z (game convention)
    const wrapper = new THREE.Group();
    if (entry.yawOffset !== 0) {
      rawScene.rotation.y += entry.yawOffset;
    }
    wrapper.add(rawScene);
    wrapper.updateMatrixWorld(true);

    // Measure and scale cleanly to real-world target length
    const box = new THREE.Box3().setFromObject(wrapper);
    const size = box.getSize(new THREE.Vector3());
    const currentLen = Math.max(size.z, 0.001);
    const scale = entry.targetLength / currentLen;
    rawScene.scale.multiplyScalar(scale);
    wrapper.updateMatrixWorld(true);

    // Re-measure after scaling, center X/Z and ground tires flush at Y = 0
    const scaledBox = new THREE.Box3().setFromObject(wrapper);
    const center = scaledBox.getCenter(new THREE.Vector3());
    rawScene.position.x -= center.x;
    rawScene.position.z -= center.z;
    rawScene.position.y -= scaledBox.min.y;
    wrapper.updateMatrixWorld(true);

    const finalSize = scaledBox.getSize(new THREE.Vector3());

    if (entry.bonnet) {
      this.addBonnet(wrapper, entry.bonnet);
    }

    // Normalize PBR materials for crisp outdoor lighting & performance
    wrapper.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;

        if (this.envMap) {
          mat.envMap = this.envMap;
          mat.envMapIntensity = 0.42;
        }

        // Disable expensive transmission pass & tone down excessive clearcoat from raw Sketchfab exports
        const wasTransmissive = mat instanceof THREE.MeshPhysicalMaterial && mat.transmission > 0;
        if (mat instanceof THREE.MeshPhysicalMaterial) {
          if (mat.transmission > 0) mat.transmission = 0;
          if (mat.clearcoat > 0.35) {
            mat.clearcoat = 0.25;
            mat.clearcoatRoughness = Math.max(mat.clearcoatRoughness, 0.26);
          }
        }

        const n = (mat.name || '').toLowerCase();
        const isLightGlass =
          n.includes('red_glass') ||
          n.includes('light_glass') ||
          n.includes('lens') ||
          n.includes('light') ||
          n.includes('lamp') ||
          n === 'glass-0';
        // Windows by name, plus any untextured see-through material that is not a lamp cover
        const isWindowGlass =
          !isLightGlass &&
          !n.includes('mirror') &&
          (n.includes('glass') ||
            n.includes('window') ||
            n.includes('windshield') ||
            n.includes('stuklo') ||
            (!mat.map && (wasTransmissive || (mat.transparent && mat.opacity < 0.9))));
        if (isWindowGlass) {
          // Fully blacked-out privacy glass: the cabins are never visible. Blended glTF
          // materials load with depthWrite off, which let the interior draw over the pane.
          mat.transparent = false;
          mat.depthWrite = true;
          mat.alphaTest = 0;
          mat.map = null;
          mat.alphaMap = null;
          mat.side = THREE.DoubleSide;
          mat.opacity = 1.0;
          mat.color.setHex(0x0b121c);
          mat.roughness = 0.16;
          mat.metalness = 0.18;
          mat.envMapIntensity = 0.6;
          mat.needsUpdate = true;
        } else if (n.includes('tire') || n.includes('tyre') || n.includes('rubber')) {
          mat.roughness = 0.88;
          mat.metalness = 0.04;
          mat.envMapIntensity = 0.15;
        } else {
          // Prevent raw GLB materials from looking like wet glossy plastic
          mat.roughness = Math.max(mat.roughness, 0.32);
          if (mat.metalness > 0.85 && mat.roughness > 0.45) {
            mat.metalness = 0.28;
          }
        }
      }
    });

    return {
      scene: wrapper,
      width: Math.min(2.0, Math.max(1.65, finalSize.x * 0.92)),
      length: finalSize.z,
    };
  }

  /** Closes an open engine bay with a gently crowned panel in the car's own paint. */
  private addBonnet(wrapper: THREE.Group, b: NonNullable<RealCarCatalogEntry['bonnet']>): void {
    let paint: THREE.Material | null = null;
    wrapper.traverse((obj) => {
      if (paint || !(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      paint = mats.find((m) => (m.name || '').toLowerCase().includes('paint')) ?? null;
    });
    if (!paint) return;

    const COLS = 10;
    const ROWS = 9; // row 0 is a lip folded down over the nose
    const positions: number[] = [];
    const indices: number[] = [];
    for (let r = 0; r <= ROWS; r++) {
      const lip = r === 0;
      const t = lip ? 0 : (r - 1) / (ROWS - 1); // 0 at the nose, 1 at the windscreen
      const z = THREE.MathUtils.lerp(b.zFront, b.zBack, t) - (lip ? 0.06 : 0);
      const halfWidth = b.halfWidth * (0.93 + 0.07 * Math.min(1, t * 2.5)); // tapers at the nose
      const rise = THREE.MathUtils.lerp(b.yFront, b.yBack, t) + Math.sin(t * Math.PI) * 0.014;
      for (let c = 0; c <= COLS; c++) {
        const u = (c / COLS) * 2 - 1;
        const y = rise + b.crown * (1 - u * u) - (lip ? 0.085 : 0);
        positions.push(u * halfWidth, y, z);
      }
    }
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const a = r * (COLS + 1) + c;
        const d = a + COLS + 1;
        indices.push(a, d, a + 1, a + 1, d, d + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    // Own copy of the paint without its texture maps: the panel has no UVs to sample them with.
    // This body is coloured by its texture, so it is never re-tinted per car; the panel gets
    // the matching silver-white and a name the per-car paint tint does not pick up.
    const bonnetMat = (paint as THREE.MeshStandardMaterial).clone();
    bonnetMat.name = 'bonnet-panel';
    bonnetMat.color.setHex(b.color);
    bonnetMat.metalness = 0.38;
    bonnetMat.roughness = 0.36;
    bonnetMat.map = null;
    bonnetMat.normalMap = null;
    bonnetMat.roughnessMap = null;
    bonnetMat.metalnessMap = null;
    bonnetMat.aoMap = null;
    bonnetMat.emissiveMap = null;

    const bonnet = new THREE.Mesh(geo, bonnetMat);
    bonnet.name = 'bonnet';
    wrapper.add(bonnet);
  }

  private attachModelInstance(car: TrafficCar, template: LoadedTemplate): void {
    const clone = template.scene.clone(true);
    car.halfWidth = template.width * 0.5;
    car.halfLength = template.length * 0.5;
    car.axleHalf = template.length * 0.3;

    // Tint the primary paint material per vehicle instance for rich street variety
    const clonedPaintMats = new Map<THREE.Material, THREE.Material>();
    clone.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const origMats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const nextMats = origMats.map((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const name = (m.name || '').toLowerCase();
        const isPaint =
          name === 'paint-0' ||
          name === 'body' ||
          name === 'carosserie' ||
          name === 'ceramic pearl white' ||
          name.includes('coloured') ||
          name.includes('carpaint') ||
          name.includes('car_paint') ||
          name.includes('paint');
        if (isPaint && !m.map) {
          let replacement = clonedPaintMats.get(m);
          if (!replacement) {
            const p = m.clone();
            p.color.setHex(car.paintColor);
            p.metalness = 0.38;
            p.roughness = 0.36;
            if (p instanceof THREE.MeshPhysicalMaterial) {
              p.clearcoat = 0.24;
              p.clearcoatRoughness = 0.28;
            }
            if (this.envMap) {
              p.envMap = this.envMap;
              p.envMapIntensity = 0.5;
            }
            clonedPaintMats.set(m, p);
            replacement = p;
          }
          return replacement;
        }
        return m;
      });
      obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
    });

    // Full and distant version sit side by side; update() shows one of them
    car.lodMesh = clone.getObjectByName(TRAFFIC_LOD_NAME) ?? null;
    car.fullMeshes = clone.children.filter((c) => c !== car.lodMesh);
    car.lodLevel = -1;
    // No part of the body moves within the car, and only one of the two versions is drawn:
    // the parts keep fixed local matrices, and whichever version is hidden is skipped
    freezeStatic(clone);
    for (const part of car.fullMeshes) skipMatricesWhileHidden(part);
    if (car.lodMesh) skipMatricesWhileHidden(car.lodMesh);
    car.modelHolder.add(clone);
  }

  /**
   * Draws each car with as much as can be seen of it from `viewPos`: the full mesh close
   * up, the decimated one farther out, no cast shadow beyond the shadow cascades' reach,
   * and nothing at all once the fog has swallowed it (`cullDistance`). Only what is drawn
   * changes: a car out of sight keeps driving, colliding and honking exactly as before.
   */
  private updateDetail(car: TrafficCar, viewPos: THREE.Vector3, cullDistance: number): void {
    const dist = Math.hypot(car.x - viewPos.x, car.z - viewPos.z);
    // A little slack around the level the car is in, so it does not flicker on a boundary
    const slack = (level: number): number => (car.lodLevel >= level ? -3 : 3);
    const level =
      dist > cullDistance + slack(3) ? 3
      : dist > QUALITY.trafficShadowDistance + slack(2) ? 2
      : dist > QUALITY.trafficLodDistance + slack(1) && car.lodMesh ? 1
      : 0;
    if (level === car.lodLevel) return;
    car.lodLevel = level;
    car.root.visible = level < 3;
    const useLod = level >= 1 && !!car.lodMesh;
    for (const part of car.fullMeshes) part.visible = !useLod;
    if (car.lodMesh) {
      car.lodMesh.visible = useLod;
      for (const mesh of car.lodMesh.children) mesh.castShadow = level < 2;
    }
  }

  /**
   * `parked` lists the player's vehicles left standing empty: traffic drives around them
   * (waiting behind only while oncoming traffic is in the way or there is no room), and
   * does not honk at a car nobody sits in. `gates` are closed level crossings: a car that has
   * not yet entered one waits at its barrier, one already inside drives on out.
   */
  public update(
    dt: number,
    playerPos: THREE.Vector3,
    isNight: boolean,
    parked: readonly THREE.Vector3[] = [],
    gates: ReadonlyArray<{ x: number; z: number; half: number }> = [],
    viewPos: THREE.Vector3 = playerPos,
    cullDistance = Infinity
  ): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const fwdX = -Math.sin(car.heading);
      const fwdZ = -Math.cos(car.heading);
      const rightX = Math.cos(car.heading);
      const rightZ = -Math.sin(car.heading);

      // 1. Slow down for bends and U-turns
      let targetSpeed = Math.min(car.cruiseSpeed, routeSpeedLimit(car.route, car.distance));
      let obstacleAhead = false;
      let playerAhead = false;

      // 2. Yield to player car if directly ahead in the same lane within ~14.5m
      const pdx = playerPos.x - car.x;
      const pdz = playerPos.z - car.z;
      const pAhead = pdx * fwdX + pdz * fwdZ;
      const pSide = Math.abs(pdx * rightX + pdz * rightZ);
      if (pAhead > 0 && pAhead < 14.5 && pSide < 2.55) {
        obstacleAhead = true;
        playerAhead = true;
        if (pAhead < 7.0) {
          targetSpeed = 0;
        } else {
          const factor = (pAhead - 7.0) / (14.5 - 7.0);
          targetSpeed = Math.min(targetSpeed, car.cruiseSpeed * factor);
        }
      }

      // 2a. Wait at the barrier of a closed level crossing (and stay patient in the queue behind it)
      let waitingAtGate = false;
      for (const g of gates) {
        const gx = g.x - car.x;
        const gz = g.z - car.z;
        const gAhead = gx * fwdX + gz * fwdZ - g.half - car.halfLength;
        const gSide = Math.abs(gx * rightX + gz * rightZ);
        if (gAhead >= -1.5 && gAhead <= 60 && gSide <= 12) {
          waitingAtGate = true;
        }
        if (gAhead < -1.5 || gAhead > 16 || gSide > 6) continue;
        obstacleAhead = true;
        if (gAhead < 2.5) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, (car.cruiseSpeed * (gAhead - 2.5)) / 13.5);
      }

      // 2b. Drive around the player's empty vehicles standing in the lane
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

        // Pass on whichever side needs the smaller move and still fits on the road
        const left = qSide - need;
        const right = qSide + need;
        let want = NaN;
        if (right <= PASS_MAX_RIGHT && right < -left) want = right;
        else if (left >= -PASS_MAX_LEFT) want = left;
        else if (right <= PASS_MAX_RIGHT) want = right;

        const alongside = qAhead < car.halfLength + 3.2;
        let blocked = Number.isNaN(want);
        if (!blocked && want < 0 && !alongside) {
          // Pulling into the opposite lane: wait for oncoming traffic to clear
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
            // Wait well back, so there is room to pull out once the way is clear
            if (qAhead < PASS_WAIT_DIST) targetSpeed = 0;
            else {
              targetSpeed = Math.min(
                targetSpeed,
                (car.cruiseSpeed * (qAhead - PASS_WAIT_DIST)) / 7.5
              );
            }
          }
        } else {
          sideTarget = want;
          targetSpeed = Math.min(targetSpeed, PASS_SPEED);
          // Not yet clear of it sideways: creep until the gap is there
          if (alongside && qAhead > 0 && Math.abs(car.sideOffset - want) > 0.45) {
            targetSpeed = Math.min(targetSpeed, 1.0);
          }
        }
      }

      // 3. Yield to other traffic vehicles ahead in the same lane
      for (let j = 0; j < this.cars.length; j++) {
        if (i === j) continue;
        const other = this.cars[j];
        let oAhead: number;
        if (other.route === car.route) {
          oAhead = wrapDistance(car.route, other.distance - car.distance);
        } else {
          const odx = other.x - car.x;
          const odz = other.z - car.z;
          oAhead = odx * fwdX + odz * fwdZ;
          const oSide = Math.abs(odx * rightX + odz * rightZ);
          if (oSide >= 2.2) continue;
          if (oAhead > 0.5 && oAhead < 14.5 && j > i) {
            const ofX = -Math.sin(other.heading);
            const ofZ = -Math.cos(other.heading);
            const back = -(odx * ofX + odz * ofZ);
            const backSide = Math.abs(
              odx * Math.cos(other.heading) - odz * Math.sin(other.heading)
            );
            if (back > 0.5 && back < 14.5 && backSide < 2.2) continue;
          }
        }
        if (oAhead > 0.5 && oAhead < 14.5) {
          obstacleAhead = true;
          if (oAhead < 7.8) {
            targetSpeed = 0;
          } else {
            const factor = (oAhead - 7.8) / (14.5 - 7.8);
            targetSpeed = Math.min(targetSpeed, car.cruiseSpeed * factor);
          }
        }
      }

      // 4. Smooth acceleration / braking
      const prevSpeed = car.currentSpeed;
      if (car.currentSpeed > targetSpeed) {
        const decel = obstacleAhead ? 13.5 : 7.5;
        car.currentSpeed = Math.max(targetSpeed, car.currentSpeed - decel * safeDt);
      } else {
        const accel = 5.2;
        car.currentSpeed = Math.min(targetSpeed, car.currentSpeed + accel * safeDt);
      }

      const decelerating = prevSpeed - car.currentSpeed > 0.03;
      const stoppedForObstacle = obstacleAhead && car.currentSpeed < 1.2;
      car.isBraking = decelerating || stoppedForObstacle;

      // 4b. Ease sideways toward the passing line; a standing car cannot move sideways
      const sideWant = THREE.MathUtils.clamp(
        (sideTarget - car.sideOffset) * 1.8,
        -0.55 * car.currentSpeed,
        0.55 * car.currentSpeed
      );
      car.sideVel += (sideWant - car.sideVel) * Math.min(1, safeDt * 5);
      car.sideOffset += car.sideVel * safeDt;
      if (sideTarget === 0 && Math.abs(car.sideOffset) < 0.01 && Math.abs(car.sideVel) < 0.01) {
        car.sideOffset = 0;
        car.sideVel = 0;
      }

      // 5. Advance along closed route
      car.distance = wrapDistance(car.route, car.distance + car.currentSpeed * safeDt);

      // 6. Update 3D transform & night headlight glow
      this.updatePose(car, safeDt, false);

      // 7. Held up by the player: after a moment of patience, honk and flash the headlights,
      //    then keep protesting every few seconds (with a long blast once it drags on)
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
      this.updateDetail(car, viewPos, cullDistance);
      if (glowOn && car.root.visible) this.fitGlowToGround(car);
    }
  }

  private updatePose(car: TrafficCar, dt: number, snap: boolean): void {
    const front = sampleRoute(car.route, car.distance + car.axleHalf, this.frontAxle);
    const rear = sampleRoute(car.route, car.distance - car.axleHalf, this.rearAxle);
    car.x = (front.x + rear.x) * 0.5;
    car.z = (front.z + rear.z) * 0.5;
    const dx = front.x - rear.x;
    const dz = front.z - rear.z;
    if (dx * dx + dz * dz > 1e-6) car.heading = Math.atan2(-dx, -dz);
    if (car.sideOffset !== 0) {
      // Shift off the lane path and point the nose along the actual direction of travel
      const rx = Math.cos(car.heading);
      const rz = -Math.sin(car.heading);
      car.x += rx * car.sideOffset;
      car.z += rz * car.sideOffset;
      const speed = Math.max(car.currentSpeed, 1.5);
      const vx = -Math.sin(car.heading) * speed + rx * car.sideVel;
      const vz = -Math.cos(car.heading) * speed + rz * car.sideVel;
      car.heading = Math.atan2(-vx, -vz);
    }

    const n = getRoadSurfaceNormal(car.x, car.z);
    this.targetNormal.set(n.nx, n.ny, n.nz);
    if (snap) car.normal.copy(this.targetNormal);
    else car.normal.lerp(this.targetNormal, Math.min(1, dt * 9)).normalize();

    car.root.position.set(
      car.x,
      getRoadSurfaceHeight(car.x, car.z),
      car.z
    );
    this.tiltQuat.setFromUnitVectors(this.worldUp, car.normal);
    this.yawQuat.setFromAxisAngle(this.worldUp, car.heading);
    car.root.quaternion.copy(this.tiltQuat).multiply(this.yawQuat);
  }

  private fitGlowToGround(car: TrafficCar): void {
    const glow = car.nightGlowMesh;
    const reach = -glow.position.z;
    const fwdX = -Math.sin(car.heading);
    const fwdZ = -Math.cos(car.heading);
    const n = car.normal;
    const planeY = car.root.position.y - ((n.x * fwdX + n.z * fwdZ) / n.y) * reach;
    const groundY = getRoadSurfaceHeight(car.x + fwdX * reach, car.z + fwdZ * reach);
    const dy = THREE.MathUtils.clamp(groundY - planeY, -0.6, 0.6);
    glow.position.y = 0.06 + dy;
    glow.rotation.x = -Math.PI / 2 + Math.atan2(dy, GLOW_HALF_LENGTH);
  }

  public getDynamicColliders(): ColliderBox[] {
    for (let c = 0; c < this.cars.length; c++) {
      const car = this.cars[c];
      const fwdX = -Math.sin(car.heading);
      const fwdZ = -Math.cos(car.heading);
      const cosH = Math.abs(fwdZ);
      const sinH = Math.abs(fwdX);
      const partHalf = car.halfLength / COLLIDER_PARTS;
      const extX = car.halfWidth * cosH + partHalf * sinH;
      const extZ = car.halfWidth * sinH + partHalf * cosH;
      for (let k = 0; k < COLLIDER_PARTS; k++) {
        const along = (2 * k + 1 - COLLIDER_PARTS) * partHalf;
        const cx = car.x + fwdX * along;
        const cz = car.z + fwdZ * along;
        const box = this.colliders[c * COLLIDER_PARTS + k];
        box.minX = cx - extX;
        box.maxX = cx + extX;
        box.minZ = cz - extZ;
        box.maxZ = cz + extZ;
      }
    }
    return this.colliders;
  }
}
