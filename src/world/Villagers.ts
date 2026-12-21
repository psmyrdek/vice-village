import { TAVERN_LAKE_SEATS, TERRACE_HOURS, TERRACE_SEATS, TERRACE_STANDS } from './tavernTerrace';
import * as THREE from 'three';
import { SMALL_COURT, isInSchoolGround, schoolToWorld } from './schoolGround';
import { SCHOOL_BENCHES } from './SchoolGroundBuilder';
import { isOnDamStructure } from './tresnaDam';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { limbSegment, loft } from '../vehicle/CharacterParts';
import {
  BRIDGE_BARRIERS,
  ColliderBox,
  DINO_OSP_PLAZA,
  FOOTBALL_PITCH,
  HALNY_PIER,
  LANDMARKS,
  ROADS,
  ROAD_SURFACE_LIFT,
  RoadSegment,
  WORLD_BOUNDS,
  getBridgeDeckAlong,
  getBridgeDeckHeight,
  getPierDeckHeight,
  getRaisedSurfaceLift,
  getStreamedRoadSegments,
  getStreamedRoadsRevision,
  getTerrainHeight,
  isOnHalnyPier,
  isOnPavement,
  isPointInLake,
  waterBodyAt,
  isOnJunctionArea,
  isPointInPlaza,
  pointToSegmentDistance,
} from './mapData';
import { summitNear } from './corridors';
import { BUS_STOP_SEATS, PEDESTRIAN_CROSSINGS } from './RoadBuilder';
import { forEachRailSegment } from './railLine';
import { freezeStatic } from './sceneGraph';
import { isOnExpressway } from './roadClearance';
import { LifePlace, hasLampSource, isBusStopSeat, lampsNear, lifePlacesRevision, placesNear } from './lifePlaces';

/**
 * Villagers: people out on foot, wherever the player is on the map (Zarzecze, Tresna, Oczków,
 * Zadziele, Żywiec, Pietrzykowice, Międzybrodzie along the Przegibek road). They walk the kostka
 * pavements and the road verges (on a street without a pavement they keep to the left, facing the
 * traffic, as the Polish highway code says), cross at the zebra crossings or wherever the street
 * is quiet, sit at the bus stops and on the football bleachers, fish off the piers, kick about on
 * the pitch, stroll on the beaches and stand chatting outside the shops and churches and at the
 * village junctions (lifePlaces.ts). How many: as many as the houses around the mover suggest (a
 * town street, a hamlet, open country), fewer after dark (and only on lit streets), fewer in the
 * rain (under umbrellas or hurrying), a hiker or two near the passes and on Żar, and nobody ever
 * walks into the lake.
 *
 * They exist only around the player (spawned out of sight, dropped once far away). When fewer
 * are wanted (dusk, rain, a quieter street) the surplus goes home: in at a front door on their
 * side of the street, or off down the street until out of the picture; nobody vanishes in view.
 * They never walk through a solid (buildings, posts, fences, shelters, guardrails), and a chat
 * group is two or three people, never one. They step
 * out of the way of the player's car and bikes, walk round parked vehicles and NPC cars, wait
 * for traffic before crossing (and NPC traffic stops for them, see TrafficSystem.update), and
 * are solid for every mover (getColliders()).
 *
 * With each other: some walk in pairs side by side, people meeting head on both keep to the
 * right, nod, and now and then stop for a chat; a chat group listens to whoever is talking. With
 * the player: they look at who comes close, greet someone on foot, thank a driver who lets them
 * cross, shout after one who made them jump, turn round at a horn or a crash. Beside the
 * player's standing car some take a picture of it and some wave their fist at it (react()).
 *
 * Drawing: the procedural body of the player's walker (CharacterParts) baked into one geometry
 * per body part, one InstancedMesh per part with per-instance colours, so the whole crowd is
 * ~16 draw calls whatever its size. Each villager's joints are animated on the CPU (the same
 * gait as Pedestrian.ts, simplified) and written into the instance matrices.
 */

// Skeleton (metres, same proportions as Pedestrian.ts)
const HIP_Y = 0.96;
const THIGH = 0.45;
const SHIN = 0.44;
const UPPER_ARM = 0.29;
const FOREARM = 0.25;

type Mode =
  | 'walk' // following a road edge
  | 'waitCross' // at the kerb, waiting for a gap in the traffic
  | 'cross' // crossing the carriageway
  | 'chat' // standing in a group
  | 'stand' // standing alone (on the pier, at the touchline)
  | 'sit' // bench / bleachers
  | 'fish' // angler on the pier
  | 'wander' // kids on the pitch
  | 'return' // walking back to their spot after stepping aside
  | 'escort' // walking beside the one they are out with
  | 'meet' // stopped on the pavement to talk to someone they ran into
  | 'home' // off the street to a front door (going in), or off the pier to the shore
  | 'dodge'; // jumping out of a vehicle's way

/** A short gesture at something: standing still (photo, angry), or in passing. */
type Gesture = 'photo' | 'angry' | 'wave' | 'thanks' | 'nod' | 'cheer';

type Kind = 'adult' | 'elder' | 'kid' | 'hiker' | 'angler';

interface Look {
  kind: Kind;
  top: THREE.Color;
  bottom: THREE.Color;
  legs: THREE.Color; // trousers, or tights under a skirt
  skin: THREE.Color;
  hair: THREE.Color;
  shoe: THREE.Color;
  hat: THREE.Color | null;
  skirt: boolean;
  bag: THREE.Color | null;
  backpack: THREE.Color | null;
  umbrella: THREE.Color;
  /** Opens an umbrella when it rains (the others hurry). */
  carriesUmbrella: boolean;
  /** Height and girth multipliers. */
  h: number;
  w: number;
  /** Walking speed, m/s. */
  pace: number;
  /** Forward stoop (elderly). */
  stoop: number;
}

interface WalkSeg {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  len: number;
  ux: number;
  uz: number;
  halfW: number;
  /** Distance of the walking line from the centreline. */
  off: number;
  /** A pavement on either side (pavP: the +side, at (-uz, ux); pavN: the -side). */
  pavement: boolean;
  pavP: boolean;
  pavN: boolean;
  main: boolean;
  k1: string;
  k2: string;
}

type SpotKind = 'sit' | 'fish' | 'chat' | 'stand' | 'wander';

interface Spot {
  kind: SpotKind;
  x: number;
  z: number;
  /** Seat top (sit) or NaN to sample the ground. */
  y: number;
  heading: number;
  /** Group key: a chat group spawns together. */
  group: string;
  /** Hours [from, to) when anyone is here; rain limit; allowed after dark (lamp-lit or sheltered). */
  from: number;
  to: number;
  maxRain: number;
  night: boolean;
  taken: Villager | null;
  /** Kids' pitch: wander inside this rectangle (pitch-local half sizes). */
  area?: { halfL: number; halfW: number };
  /** Wander within `area.halfL` m of (x, z) in the world (a beach), instead of the pitch. */
  world?: boolean;
  kindOfPerson?: Kind;
}

interface Villager {
  id: number;
  look: Look;
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  mode: Mode;
  /** Mode to go back to after a dodge. */
  resume: Mode;
  seg: WalkSeg | null;
  s: number;
  dir: 1 | -1;
  side: 1 | -1;
  detour: number;
  detourTarget: number;
  blocked: boolean;
  avoidTimer: number;
  waitTime: number;
  crossCooldown: number;
  jaywalkCooldown: number;
  crossFrom: number;
  crossTo: number;
  spot: Spot | null;
  /** Seconds left at a spot before moving on (bus stop) / next wander target. */
  timer: number;
  tx: number;
  tz: number;
  startle: number;
  umbrella: boolean;
  phase: number;
  idle: number;
  gesture: number;
  headTarget: number;
  /** Pavement line cache: the offset that lands on the kostka near `latS` on `latSeg`, side `latSide`. */
  latSeg: WalkSeg | null;
  latS: number;
  latSide: number;
  latOff: number;
  /** Current joint angles (see J_*). */
  j: Float32Array;
  animSkip: number;
  /** Fewer people are wanted (night, rain, a quieter place): on the way home. */
  leaving: boolean;
  /** Seconds since `leaving` was set. */
  leaveTime: number;
  /** 'home' mode: the house they are going into (null: walking off the pier to the shore). */
  door: ColliderBox | null;
  /** Seconds before the next look for a front door. */
  doorWait: number;
  /** Seconds spent unable to move where they meant to (a solid in the way). */
  stuck: number;
  /** A chat group's members (the same array for all of them); null when not chatting. */
  mates: Villager[] | null;
  /** Removed from the world (mates still hold the reference). */
  gone: boolean;
  /** What they make of a car standing beside them: takes pictures, gets cross, or takes no notice. */
  likes: 'photo' | 'angry' | 'none';
  act: Gesture | null;
  /** Seconds into the gesture, and how long it lasts. */
  actTime: number;
  actLength: number;
  /** The gesture is at the player's standing car (it ends when the car drives off). */
  atCar: boolean;
  /** Jumped out of the player's way and will let them know. */
  furious: boolean;
  /** The picture has been taken. */
  shot: boolean;
  /** Seconds until they may take notice of the player's car again, and of the player on foot. */
  noticeIn: number;
  greetIn: number;
  /** Looking at (gazeX, gazeZ) for this many more seconds, after `gazeDelay`. */
  gaze: number;
  gazeDelay: number;
  gazeX: number;
  gazeZ: number;
  /** The one they walk beside ('escort') or who walks beside them. */
  buddy: Villager | null;
  /** Who they have stopped to talk to ('meet'). */
  partner: Villager | null;
  /** Seconds until they take notice of a passer-by again. */
  meetIn: number;
}

/** cos of the half-angle beyond which someone is out of the picture (wider than any view's half-width). */
const OUT_OF_FRAME_COS = 0.45;
/** Body radius for collisions with the static solids (boxes, guardrails). */
const BODY_R = 0.22;
/** Guardrail segment as the movers read it (BRIDGE_BARRIERS). */
interface RailSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfThick: number;
}
/** Why a villager was taken out of the world (debug tally, `__vv.villagers().removed`). */
type RemoveReason = 'far' | 'hidden' | 'door' | 'jump';

// Joint slots
const J_HIP = 0; // + side index (0 = left, 1 = right)
const J_KNEE = 2;
const J_SH_X = 4;
const J_SH_Z = 6;
const J_EL = 8;
const J_BOB = 10;
const J_LEAN = 11;
const J_TWIST = 12;
const J_HEAD_Y = 13;
const J_HEAD_X = 14;
const J_HIP_Z = 15;
const J_COUNT = 16;

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
const col = (hex: number): THREE.Color => new THREE.Color(hex);

const TOPS = [0x1e3a5f, 0x4b5563, 0x7f1d1d, 0x4d5d2a, 0xc8b99a, 0x1f2937, 0xb91c1c, 0x7aa6c8, 0xc79a2b, 0x2f5d3a, 0xe5e7eb, 0x6b4f8a, 0x0f766e, 0x9a3412];
const ELDER_TOPS = [0x8b7d6b, 0x5b4636, 0x6b7280, 0x3f3f46, 0x7c6a55, 0x4a5a4a, 0x8a4f4f];
const KID_TOPS = [0xef4444, 0xf59e0b, 0x22c55e, 0x3b82f6, 0xec4899, 0xfacc15, 0x14b8a6];
const BOTTOMS = [0x2c3e64, 0x1e293b, 0x374151, 0x111827, 0x3b4a6b, 0x6b5b45, 0x4b5563, 0x8a7a5c];
const SKIRTS = [0x1e293b, 0x7f1d1d, 0x3f3a5c, 0x5b4636, 0x334155, 0x7c2d12];
const SKINS = [0xe8b896, 0xe0ac86, 0xd6a07a, 0xf0c8a8, 0xc8916a, 0xeac0a0];
const HAIRS = [0x2b1a10, 0x3b2414, 0x5a3a1e, 0x8a6a3a, 0xb8955a, 0x161210, 0x6e4a2a];
const GREY_HAIRS = [0x9ca3af, 0xc7c9cc, 0xe5e7eb, 0x8a8f96];
const SHOES = [0xf1f5f9, 0x1f2937, 0x5b3a22, 0x6b7280, 0x111827];
const UMBRELLAS = [0x111827, 0x1e3a8a, 0x991b1b, 0x166534, 0x6d28d9, 0xca8a04, 0x0e7490];
const CAMERA_BODY = new THREE.Color(0xb9bec6);
const BAGS = [0xd6d3d1, 0x92400e, 0x1f2937, 0xdc2626, 0x15803d];

function makeLook(kind: Kind): Look {
  const female = Math.random() < 0.5;
  const skirt = (kind === 'adult' || kind === 'elder') && female && Math.random() < 0.45;
  const skin = col(pick(SKINS));
  let top = col(pick(kind === 'elder' ? ELDER_TOPS : kind === 'kid' ? KID_TOPS : TOPS));
  let bottom = col(pick(skirt ? SKIRTS : BOTTOMS));
  let backpack: THREE.Color | null = null;
  let hat: THREE.Color | null = null;
  let h = rand(0.93, 1.07) * (female ? 0.95 : 1);
  let w = rand(0.92, 1.14) * (female ? 0.94 : 1);
  let pace = rand(1.2, 1.5);
  let stoop = 0;
  if (kind === 'elder') {
    pace = rand(0.85, 1.1);
    stoop = rand(0.06, 0.14);
    w *= 1.04;
    if (!female && Math.random() < 0.6) hat = col(pick([0x4b4237, 0x374151, 0x5b4d3a]));
  } else if (kind === 'kid') {
    h = rand(0.6, 0.74);
    w = h * rand(1.02, 1.12);
    pace = rand(1.3, 1.6);
  } else if (kind === 'hiker') {
    top = col(pick([0xdc2626, 0x2563eb, 0x16a34a, 0xea580c, 0x0f766e]));
    bottom = col(pick([0x374151, 0x1f2937, 0x57534e]));
    backpack = col(pick([0x1f2937, 0x9a3412, 0x1e3a8a, 0x3f6212]));
    pace = rand(1.15, 1.35);
  } else if (kind === 'angler') {
    top = col(pick([0x4d5d2a, 0x3f4a2a, 0x5b5a3a, 0x374151]));
    bottom = col(pick([0x374151, 0x3b4a2a, 0x2c3e64]));
    hat = Math.random() < 0.7 ? col(pick([0x4d5d2a, 0x57534e, 0x1f2937])) : null;
  }
  const grey = kind === 'elder' || (kind === 'adult' && Math.random() < 0.12);
  return {
    kind,
    top,
    bottom,
    legs: skirt ? col(pick([0x2a2522, 0x4b3a33, 0x1f1a17])).lerp(skin, Math.random() < 0.4 ? 0.85 : 0) : bottom,
    skin,
    hair: col(pick(grey ? GREY_HAIRS : HAIRS)),
    shoe: col(pick(SHOES)),
    hat,
    skirt,
    bag: kind === 'adult' || kind === 'elder' ? (Math.random() < 0.3 ? col(pick(BAGS)) : null) : null,
    backpack,
    umbrella: col(pick(UMBRELLAS)),
    carriesUmbrella: kind !== 'kid' && Math.random() < 0.7,
    h,
    w,
    pace,
    stoop,
  };
}

// ---------------------------------------------------------------- geometry

/** Bakes the meshes of `root` (positioned in its own frame) into one geometry, with vertex grey from `tint`. */
function bake(root: THREE.Object3D, tint: (m: THREE.Material) => number | null): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = tint(mesh.material as THREE.Material);
    if (g === null) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    for (const name of Object.keys(geo.attributes)) {
      if (name !== 'position' && name !== 'normal') geo.deleteAttribute(name);
    }
    const n = geo.attributes.position.count;
    const c = new Float32Array(n * 3).fill(g);
    geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
    parts.push(geo);
  });
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return merged;
}

function single(geo: THREE.BufferGeometry, grey = 1, at?: THREE.Vector3): THREE.BufferGeometry {
  const g = new THREE.Group();
  const m = new THREE.Mesh(geo, WHITE);
  if (at) m.position.copy(at);
  g.add(m);
  return bake(g, () => grey);
}

const WHITE = new THREE.MeshBasicMaterial();
const DARK = new THREE.MeshBasicMaterial();
const TRIM = new THREE.MeshBasicMaterial();
const tintOf = (m: THREE.Material): number => (m === DARK ? 0.16 : m === TRIM ? 0.78 : 1);

type PartId =
  | 'hips' | 'skirt' | 'torso' | 'head' | 'hair' | 'hat'
  | 'upperArm' | 'forearm' | 'hand' | 'thigh' | 'shin' | 'shoe'
  | 'bag' | 'backpack' | 'umbrella' | 'rod' | 'camera';

const PART_IDS: PartId[] = ['hips', 'skirt', 'torso', 'head', 'hair', 'hat', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'shoe', 'bag', 'backpack', 'umbrella', 'rod', 'camera'];
/** Parts drawn twice per villager (left and right). */
const PAIRED = new Set<PartId>(['upperArm', 'forearm', 'hand', 'thigh', 'shin', 'shoe']);
/** Small parts that cast no shadow (too small to see in a shadow map's texels). */
const SMALL = new Set<PartId>(['hand', 'shoe', 'hair', 'hat', 'bag', 'rod', 'camera']);

function buildPartGeometries(): Record<PartId, THREE.BufferGeometry> {
  const g = (fn: (grp: THREE.Group) => void): THREE.Group => {
    const grp = new THREE.Group();
    fn(grp);
    return grp;
  };
  const add = (grp: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    grp.add(m);
    return m;
  };

  const hips = loft(
    [
      { y: -0.105, rx: 0.07, rz: 0.075, z: 0.004 },
      { y: -0.07, rx: 0.14, rz: 0.1, z: 0.008 },
      { y: -0.01, rx: 0.168, rz: 0.116, z: 0.01 },
      { y: 0.07, rx: 0.165, rz: 0.112, z: 0.006 },
      { y: 0.14, rx: 0.155, rz: 0.105 },
    ],
    12,
    2.4
  );
  const skirt = loft(
    [
      { y: 0.13, rx: 0.17, rz: 0.118 },
      { y: 0.0, rx: 0.19, rz: 0.135 },
      { y: -0.22, rx: 0.225, rz: 0.17, z: -0.005 },
      { y: -0.46, rx: 0.255, rz: 0.2, z: -0.01 },
    ],
    14,
    2.2
  );

  // Torso in the spine frame: jacket body, elasticated hem and stand collar (trim tone)
  const torso = bake(
    g((grp) => {
      add(
        grp,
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
          14,
          2.3
        ),
        WHITE
      );
      add(grp, loft([{ y: -0.085, rx: 0.184, rz: 0.129, z: 0.006 }, { y: -0.045, rx: 0.19, rz: 0.134, z: 0.006 }], 14, 2.3), TRIM);
      add(grp, loft([{ y: 0.475, rx: 0.074, rz: 0.076, z: 0.01 }, { y: 0.535, rx: 0.066, rz: 0.07, z: 0.012 }], 10), TRIM);
    }),
    tintOf
  );

  // Head (head frame): the walker's head (CharacterParts.buildHead) with fewer facets, seen
  // from a few metres away at the closest
  const head = bake(
    g((grp) => {
      add(grp, new THREE.CylinderGeometry(0.044, 0.05, 0.12, 8), WHITE, 0, 0.02, 0.012);
      add(
        grp,
        loft(
          [
            { y: 0.043, rx: 0.026, rz: 0.03, z: -0.03 },
            { y: 0.058, rx: 0.05, rz: 0.06, z: -0.018 },
            { y: 0.095, rx: 0.067, rz: 0.085, z: -0.006 },
            { y: 0.145, rx: 0.076, rz: 0.096 },
            { y: 0.195, rx: 0.079, rz: 0.1, z: 0.002 },
            { y: 0.235, rx: 0.073, rz: 0.094, z: 0.004 },
            { y: 0.262, rx: 0.054, rz: 0.07, z: 0.005 },
            { y: 0.277, rx: 0.026, rz: 0.034, z: 0.005 },
          ],
          12
        ),
        WHITE
      );
      const nose = add(grp, new THREE.SphereGeometry(0.017, 5, 3), WHITE, 0, 0.156, -0.097);
      nose.scale.set(0.8, 1.5, 1.1);
      nose.rotation.x = -0.35;
      for (const side of [-1, 1]) {
        const eye = add(grp, new THREE.SphereGeometry(0.011, 5, 3), DARK, side * 0.031, 0.187, -0.091);
        eye.scale.set(1, 1.15, 0.6);
        const ear = add(grp, new THREE.SphereGeometry(0.022, 5, 3), WHITE, side * 0.079, 0.165, 0.012);
        ear.scale.set(0.4, 1, 0.7);
        const brow = add(grp, new THREE.BoxGeometry(0.03, 0.007, 0.01), DARK, side * 0.032, 0.207, -0.091);
        brow.rotation.set(0, side * -0.38, side * -0.08);
      }
    }),
    tintOf
  );
  const hair = single(
    loft(
      [
        { y: 0.092, rx: 0.062, rz: 0.036, z: 0.064 },
        { y: 0.125, rx: 0.076, rz: 0.048, z: 0.058 },
        { y: 0.165, rx: 0.083, rz: 0.058, z: 0.05 },
        { y: 0.2, rx: 0.086, rz: 0.084, z: 0.026 },
        { y: 0.222, rx: 0.085, rz: 0.1, z: 0.008 },
        { y: 0.25, rx: 0.076, rz: 0.094, z: 0.006 },
        { y: 0.276, rx: 0.056, rz: 0.072, z: 0.008 },
        { y: 0.29, rx: 0.026, rz: 0.034, z: 0.01 },
      ],
      12
    )
  );
  // Flat cap (kaszkiet) / angler's hat
  const hat = bake(
    g((grp) => {
      const crown = add(grp, new THREE.CylinderGeometry(0.083, 0.092, 0.07, 12), WHITE, 0, 0.255, 0.008);
      crown.scale.set(1, 1, 1.12);
      const brim = add(grp, new THREE.BoxGeometry(0.15, 0.014, 0.08), TRIM, 0, 0.228, -0.1);
      brim.rotation.x = 0.18;
    }),
    tintOf
  );

  const upperArm = single(limbSegment(UPPER_ARM, 0.066, 0.048, { bulge: 0.004, bulgeAt: 0.35, radial: 8 }));
  // Forearm (elbow frame) with a trim cuff; the hand is its own part (skin) on the same joint
  const forearm = bake(
    g((grp) => {
      add(grp, limbSegment(FOREARM, 0.046, 0.036, { bulge: 0.003, bulgeAt: 0.25, radial: 8 }), WHITE);
      add(grp, new THREE.CylinderGeometry(0.039, 0.037, 0.032, 8), TRIM, 0, -FOREARM + 0.004, 0);
    }),
    tintOf
  );
  // Mitten hand (CharacterParts.buildHand, lighter), hanging from the wrist
  const handGeo = bake(
    g((grp) => {
      const y0 = -FOREARM - 0.012;
      add(
        grp,
        loft(
          [
            { y: 0.01, rx: 0.02, rz: 0.026 },
            { y: -0.035, rx: 0.022, rz: 0.04 },
            { y: -0.085, rx: 0.021, rz: 0.04, z: -0.004 },
            { y: -0.13, rx: 0.017, rz: 0.03, z: -0.01 },
            { y: -0.155, rx: 0.009, rz: 0.016, z: -0.014 },
          ],
          6
        ),
        WHITE,
        0,
        y0,
        0
      );
      const thumb = add(grp, new THREE.CapsuleGeometry(0.011, 0.04, 1, 4), WHITE, -0.008, y0 - 0.055, -0.044);
      thumb.rotation.x = 0.45;
    }),
    () => 1
  );

  const thigh = single(limbSegment(THIGH, 0.086, 0.058, { bulge: 0.004, bulgeAt: 0.3, depth: 1.08, radial: 8 }));
  const shin = single(
    loft(
      [
        { y: 0.035, rx: 0.045 },
        { y: 0, rx: 0.058, rz: 0.061 },
        { y: -0.12, rx: 0.056, rz: 0.062, z: 0.007 },
        { y: -0.27, rx: 0.05, rz: 0.053, z: 0.004 },
        { y: -0.385, rx: 0.05, rz: 0.054 },
      ],
      8
    )
  );
  // Shoe in the knee frame (the foot joint does not bend)
  const shoe = bake(
    g((grp) => {
      add(grp, new THREE.CylinderGeometry(0.032, 0.034, 0.09, 8), WHITE, 0, -SHIN + 0.03, 0);
      add(
        grp,
        loft(
          [
            { y: -0.048, rx: 0.05, rz: 0.13, z: -0.045 },
            { y: -0.02, rx: 0.049, rz: 0.126, z: -0.043 },
            { y: 0.005, rx: 0.045, rz: 0.095, z: -0.018 },
            { y: 0.028, rx: 0.041, rz: 0.06, z: 0.008 },
            { y: 0.045, rx: 0.037, rz: 0.046, z: 0.012 },
          ],
          8,
          2.6
        ),
        WHITE,
        0,
        -SHIN,
        0
      );
      add(grp, loft([{ y: -0.07, rx: 0.05, rz: 0.13, z: -0.045 }, { y: -0.045, rx: 0.053, rz: 0.134, z: -0.045 }], 8, 2.6), DARK, 0, -SHIN, 0);
    }),
    tintOf
  );

  // Shopping bag hanging from the hand (elbow frame)
  const bag = bake(
    g((grp) => {
      add(grp, new THREE.BoxGeometry(0.09, 0.3, 0.32), WHITE, 0, -FOREARM - 0.26, -0.02);
      add(grp, new THREE.BoxGeometry(0.02, 0.1, 0.14), TRIM, 0, -FOREARM - 0.08, -0.02);
    }),
    tintOf
  );
  // Rucksack on the back (spine frame)
  const backpack = bake(
    g((grp) => {
      add(grp, new THREE.BoxGeometry(0.3, 0.42, 0.17), WHITE, 0, 0.24, 0.21);
      add(grp, new THREE.BoxGeometry(0.31, 0.1, 0.19), TRIM, 0, 0.42, 0.21);
    }),
    tintOf
  );
  // Umbrella: origin at the grip, canopy 0.95 m above it
  const umbrella = bake(
    g((grp) => {
      add(grp, new THREE.CylinderGeometry(0.011, 0.011, 1.0, 5), DARK, 0, 0.5, 0);
      add(grp, new THREE.ConeGeometry(0.6, 0.26, 10), WHITE, 0, 1.05, 0);
    }),
    tintOf
  );
  // Fishing rod: origin at the grip, along +Y
  const rod = single(new THREE.CylinderGeometry(0.006, 0.016, 2.9, 5), 0.2, new THREE.Vector3(0, 1.3, 0));

  // Compact camera: origin at its middle, lens toward -Z
  const camera = bake(
    g((grp) => {
      add(grp, new THREE.BoxGeometry(0.125, 0.078, 0.036), DARK);
      add(grp, new THREE.BoxGeometry(0.127, 0.022, 0.038), WHITE, 0, 0.034, 0);
      const lens = add(grp, new THREE.CylinderGeometry(0.029, 0.031, 0.045, 12), DARK, 0, -0.006, -0.038);
      lens.rotation.x = Math.PI / 2;
      add(grp, new THREE.BoxGeometry(0.026, 0.012, 0.004), WHITE, 0.04, 0.034, -0.021);
    }),
    tintOf
  );

  return { hips: single(hips), skirt: single(skirt), torso, head, hair, hat, upperArm, forearm, hand: handGeo, thigh, shin, shoe, bag, backpack, umbrella, rod, camera };
}

// ---------------------------------------------------------------- walk network

/** Does this side of the street have a pavement? */
const pavOn = (seg: WalkSeg, side: number): boolean => (side > 0 ? seg.pavP : seg.pavN);
/** The walking line's distance from the centreline on this side: the pavement, or the verge. */
const offOn = (seg: WalkSeg, side: number): number => (pavOn(seg, side) ? seg.off : seg.halfW + 0.75);
/** The side to walk on: a pavement if there is one (either, if both), else the left, facing the traffic. */
const pickSide = (seg: WalkSeg, dir: number): 1 | -1 => {
  if (seg.pavP && seg.pavN) return Math.random() < 0.5 ? 1 : -1;
  if (seg.pavP) return 1;
  if (seg.pavN) return -1;
  return -dir as 1 | -1;
};
const NET_CELL = 40;
const BOX_CELL = 10;
const endKey = (x: number, z: number): string => `${Math.round(x)},${Math.round(z)}`;

class WalkNet {
  segs: WalkSeg[] = [];
  ends = new Map<string, Array<{ seg: WalkSeg; end: 0 | 1 }>>();
  grid = new Map<string, WalkSeg[]>();
  revision = -1;

  private work: Generator<void, void, unknown> | null = null;

  /** All of it now: the start and a jump, where people are placed on it in the same frame. */
  rebuild(): void {
    this.work = null;
    for (const _ of this.steps()) {
      // no pause
    }
  }

  /**
   * Follows the streamed roads a little at a time: the network of a whole neighbourhood in the
   * frame a chunk arrives was a long frame on a phone. The old one serves until the new is whole.
   */
  follow(budgetMs: number): void {
    if (!this.work) {
      if (this.revision === getStreamedRoadsRevision()) return;
      this.work = this.steps();
    }
    const end = performance.now() + budgetMs;
    do {
      if (this.work.next().done) {
        this.work = null;
        return;
      }
    } while (performance.now() < end);
  }

  private *steps(): Generator<void, void, unknown> {
    // Roads that arrive while this runs bring a new revision, and the next round takes them in
    const revision = getStreamedRoadsRevision();
    const segs: WalkSeg[] = [];
    const ends: typeof this.ends = new Map();
    const grid: typeof this.grid = new Map();
    const addSeg = (r: RoadSegment): void => {
      if (r.noWalk) return;
      const len = Math.hypot(r.x2 - r.x1, r.z2 - r.z1);
      if (len < 0.5) return;
      const halfW = r.width / 2;
      // Kostka where it is built (the registered raised strips of the street furniture, on any
      // street of the map), side by side: a quarter, half and three quarters along
      const nx = -(r.z2 - r.z1) / len;
      const nz = (r.x2 - r.x1) / len;
      const pavedSide = (side: number): boolean => {
        for (const t of [0.25, 0.5, 0.75]) {
          const px = r.x1 + (r.x2 - r.x1) * t + nx * (halfW + 1.3) * side;
          const pz = r.z1 + (r.z2 - r.z1) * t + nz * (halfW + 1.3) * side;
          if (isOnPavement(px, pz)) return true;
        }
        return false;
      };
      // A street with a ramp or carriageway of the expressway right beside it (a slip road along
      // DW 942) has no verge to walk on there: nobody walks that stretch
      for (const t of [0.15, 0.5, 0.85]) {
        for (const side of [1, -1]) {
          if (onExpresswayLevel(r.x1 + (r.x2 - r.x1) * t + nx * (halfW + 1) * side, r.z1 + (r.z2 - r.z1) * t + nz * (halfW + 1) * side)) return;
        }
      }
      const pavP = pavedSide(1);
      const pavN = pavedSide(-1);
      const pavement = pavP || pavN;
      const seg: WalkSeg = {
        x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2, len,
        ux: (r.x2 - r.x1) / len, uz: (r.z2 - r.z1) / len,
        halfW,
        off: halfW + (pavement ? 1.3 : 0.75),
        pavement,
        pavP,
        pavN,
        main: !!r.isMain,
        k1: endKey(r.x1, r.z1),
        k2: endKey(r.x2, r.z2),
      };
      segs.push(seg);
      for (const [k, end] of [[seg.k1, 0], [seg.k2, 1]] as const) {
        const list = ends.get(k);
        if (list) list.push({ seg, end });
        else ends.set(k, [{ seg, end }]);
      }
      const pad = 12;
      const c0x = Math.floor((Math.min(r.x1, r.x2) - pad) / NET_CELL);
      const c1x = Math.floor((Math.max(r.x1, r.x2) + pad) / NET_CELL);
      const c0z = Math.floor((Math.min(r.z1, r.z2) - pad) / NET_CELL);
      const c1z = Math.floor((Math.max(r.z1, r.z2) + pad) / NET_CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cz = c0z; cz <= c1z; cz++) {
          const key = `${cx},${cz}`;
          const list = grid.get(key);
          if (list) list.push(seg);
          else grid.set(key, [seg]);
        }
      }
    };
    let n = 0;
    for (const list of [ROADS, ...getStreamedRoadSegments()]) {
      for (const r of list) {
        addSeg(r);
        if (++n % 16 === 0) yield;
      }
    }
    this.segs = segs;
    this.ends = ends;
    this.grid = grid;
    this.revision = revision;
  }

  /** Nearest segment to (x, z) within `maxDist` of its centreline, with the projection `s`. */
  nearest(x: number, z: number, maxDist: number): { seg: WalkSeg; s: number; d: number } | null {
    const list = this.grid.get(`${Math.floor(x / NET_CELL)},${Math.floor(z / NET_CELL)}`);
    if (!list) return null;
    let best: { seg: WalkSeg; s: number; d: number } | null = null;
    for (const seg of list) {
      const s = THREE.MathUtils.clamp((x - seg.x1) * seg.ux + (z - seg.z1) * seg.uz, 0, seg.len);
      const d = Math.hypot(seg.x1 + seg.ux * s - x, seg.z1 + seg.uz * s - z);
      if (d <= maxDist && (!best || d < best.d)) best = { seg, s, d };
    }
    return best;
  }
}

// ---------------------------------------------------------------- the system

export interface VillagerObstacle {
  x: number;
  z: number;
  r: number;
}

export interface VillagerUpdate {
  dt: number;
  /** The active mover. */
  moverX: number;
  moverZ: number;
  moverVX: number;
  moverVZ: number;
  /** car | roadbike | mtb | foot | boat */
  moverKind: string;
  /** Half width of the active mover (for dodging). */
  moverHalfWidth: number;
  /** Where the camera is (what is drawn is chosen from here). */
  viewX: number;
  viewZ: number;
  /** Horizontal direction the camera looks in (unit or zero). */
  viewDirX: number;
  viewDirZ: number;
  hour: number;
  rain: number;
  /** Static solids around the mover (buildings, posts, fences, furniture). */
  boxes: readonly ColliderBox[];
  /** Round obstacles: the player's parked vehicles, the player on foot. */
  circles: readonly VillagerObstacle[];
  /** NPC traffic. */
  cars: ReadonlyArray<{ readonly x: number; readonly z: number; readonly heading: number; readonly currentSpeed: number; readonly halfLength: number; readonly halfWidth: number }>;
  lamps: readonly THREE.Vector3[];
  /** Closed level crossings: centre and distance to each barrier along the road. */
  gates: ReadonlyArray<{ readonly x: number; readonly z: number; readonly half: number }>;
  /** The view is frosted over (a jump's hold): the street fills while nobody can see it. */
  masked?: boolean;
}

// The same pedestrian population, visibility and simulation range on every device.
const CROWD = {
  max: 48, base: 34, spawnMin: 45, spawnMax: 150, despawn: 190, draw: 170,
  animNear: 55, // Beyond this the animation is updated every third frame.
};

/** Houses within this of the mover give the crowd its size (a village centre, a hamlet, open country). */
const HOUSE_R = 150;
/** That many houses within HOUSE_R is a full street (the Zarzecze centre, Żywiec). */
const HOUSES_FULL = 70;
const HOUSE_CELL = 40;

/** Nobody is put down closer than this to the track's centre line (the rails, the ballast). */
const RAIL_CLEAR = 3.5;
const RAIL_CELL = 50;
/** Line 139's segments by 50 m bins (each segment in every bin its padded box touches). */
const RAIL_GRID = (() => {
  const grid = new Map<number, Array<[number, number, number, number]>>();
  forEachRailSegment((ax, az, bx, bz) => {
    const c0x = Math.floor((Math.min(ax, bx) - RAIL_CLEAR) / RAIL_CELL);
    const c1x = Math.floor((Math.max(ax, bx) + RAIL_CLEAR) / RAIL_CELL);
    const c0z = Math.floor((Math.min(az, bz) - RAIL_CLEAR) / RAIL_CELL);
    const c1z = Math.floor((Math.max(az, bz) + RAIL_CLEAR) / RAIL_CELL);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const k = (cx + 4096) * 8192 + (cz + 4096);
        const list = grid.get(k);
        if (list) list.push([ax, az, bx, bz]);
        else grid.set(k, [[ax, az, bx, bz]]);
      }
    }
  });
  return grid;
})();

/** (x, z) lies on the railway (within RAIL_CLEAR of the line). Level crossings included. */
function onRailway(x: number, z: number): boolean {
  const list = RAIL_GRID.get((Math.floor(x / RAIL_CELL) + 4096) * 8192 + (Math.floor(z / RAIL_CELL) + 4096));
  if (!list) return false;
  for (const [ax, az, bx, bz] of list) {
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ax - dx * t, z - az - dz * t) < RAIL_CLEAR) return true;
  }
  return false;
}

/**
 * (x, z) is on the expressway (a carriageway, a ramp, or its verge): nobody is put down there.
 * Under one of its viaducts it is not: that is the street or the field below.
 */
function onExpresswayLevel(x: number, z: number): boolean {
  if (!isOnExpressway(x, z, 1)) return false;
  const deck = getBridgeDeckHeight(x, z);
  return deck === null || deck - getTerrainHeight(x, z) < 2.5;
}

/** Round white glare of a camera flash. */
function flashTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.2, 'rgba(255,255,255,0.75)');
  g.addColorStop(0.5, 'rgba(220,232,255,0.18)');
  g.addColorStop(1, 'rgba(220,232,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A place to watch the football pitch from. */
const isStand = (s: Spot): boolean => s.group.startsWith('bleachers') || s.group.startsWith('touchline');

export class VillagerSystem {
  public readonly group = new THREE.Group();

  private readonly villagers: Villager[] = [];
  private readonly meshes = new Map<PartId, THREE.InstancedMesh>();
  private readonly net = new WalkNet();
  private spots: Spot[] | null = null;
  private nextId = 1;
  private spawnTimer = 0;
  private boxTimer = 0;
  private readonly boxGrid = new Map<number, ColliderBox[]>();
  /** Guardrails (BRIDGE_BARRIERS) near the mover, binned like the boxes. */
  private readonly railGrid = new Map<number, RailSeg[]>();
  private readonly detourSeen = new Set<ColliderBox>();
  /** Debug tally of removals; `inView*`: removed while drawn in front of the camera (by distance). */
  private readonly removed = { far: 0, hidden: 0, door: 0, jump: 0, inViewNear: 0, inViewMid: 0, inViewFar: 0, outOfFrame: 0 };
  private lastMoverX = NaN;
  private lastMoverZ = NaN;
  private desired = 0;
  private frame = 0;
  private readonly colliders: ColliderBox[] = [];
  private readonly colliderPool: ColliderBox[] = [];
  private readonly walkerPoints: Villager[] = [];
  /** People waiting at the kerb to cross or crossing (drivers yield to them at a zebra). */
  private readonly crosserPoints: Array<{ x: number; z: number }> = [];
  /** Houses around the mover (from the building colliders), binned for "how built-up is it here". */
  private readonly houseGrid = new Map<number, number>();
  private housesNearMover = 0;
  /** Gathering spots made from places (lifePlaces.ts) near the mover, cached by place id. */
  private readonly placeSpots = new Map<string, Spot[]>();
  private placeRev = -1;
  private placeTimer = 0;
  private placeX = NaN;
  private placeZ = NaN;
  private readonly placeScratch: LifePlace[] = [];
  /** The fixed spots (buildSpots) and the place spots in range: what trySpawnAtSpot picks from. */
  private allSpots: Spot[] = [];
  private readonly lampScratch: Array<{ x: number; z: number }> = [];
  private lampTimer = 0;

  // Matrix scratch
  private readonly mRoot = new THREE.Matrix4();
  private readonly mPelvis = new THREE.Matrix4();
  private readonly mSpine = new THREE.Matrix4();
  private readonly mHead = new THREE.Matrix4();
  private readonly mA = new THREE.Matrix4();
  private readonly mB = new THREE.Matrix4();
  private readonly mLocal = new THREE.Matrix4();
  private readonly euler = new THREE.Euler();
  private readonly v3 = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s3 = new THREE.Vector3();
  private readonly tgt = new Float32Array(J_COUNT);
  private readonly rodDir = new THREE.Vector3();
  private readonly camHand = new THREE.Vector3();
  private sunY = 1;
  private clock = 0;
  /** Seconds the player's vehicle has stood still. */
  private moverStill = 0;
  /** It stands where people walk (a pavement, a zebra). */
  private moverInTheWay = false;
  /** Seconds before the next person reacts to the standing car (never everybody at once). */
  private actGap = 0;
  private readonly flashes: Array<{ sprite: THREE.Sprite; left: number }> = [];
  /** A villager's camera goes off at (x, z). */
  public onShutter?: (x: number, z: number) => void;
  private readonly counts = new Map<PartId, number>();

  constructor() {
    this.group.name = 'villagers';
    const geos = buildPartGeometries();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0 });
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const id of PART_IDS) {
      const n = CROWD.max * (PAIRED.has(id) ? 2 : 1);
      const mesh = new THREE.InstancedMesh(geos[id], mat, n);
      mesh.name = `villagers-${id}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // The colour buffer exists from the start so the shader that is prewarmed is the one drawn
      mesh.setColorAt(0, new THREE.Color(1, 1, 1));
      mesh.setMatrixAt(0, zero);
      mesh.count = 1;
      mesh.castShadow = !SMALL.has(id);
      mesh.receiveShadow = true;
      // Instances move all over; the crowd is only ever around the player
      mesh.frustumCulled = false;
      this.meshes.set(id, mesh);
      this.group.add(mesh);
    }
    // The meshes themselves never move: only their instance buffers change
    freezeStatic(this.group);
    // Camera flashes (added after the freeze: these do move)
    const flashMat = new THREE.SpriteMaterial({ map: flashTexture(), color: 0xf2f6ff, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    for (let k = 0; k < 2; k++) {
      const sprite = new THREE.Sprite(flashMat);
      sprite.visible = false;
      this.group.add(sprite);
      this.flashes.push({ sprite, left: 0 });
    }
  }

  /** An arcade match is on: nobody else on the pitch. */
  private matchOn = false;
  /** Kids sent off the pitch for it, and their places. */
  private readonly benched: Array<{ v: Villager; from: Spot; to: Spot }> = [];

  /** How many villagers exist now, and how many the time of day and weather call for. */
  public get count(): number {
    return this.villagers.length;
  }

  public get desiredCount(): number {
    return this.desired;
  }

  /** Drops everyone (they are spawned afresh around the mover on the next update). */
  public clear(): void {
    this.dropAll();
    this.colliders.length = 0;
    this.walkerPoints.length = 0;
    this.crosserPoints.length = 0;
    this.lastMoverX = NaN;
  }

  /** Solid boxes for the movers: every villager standing or walking near the mover. */
  public getColliders(): readonly ColliderBox[] {
    return this.colliders;
  }

  /** Villagers' positions for NPC traffic (cars stop for anyone in their path). */
  public getWalkers(): ReadonlyArray<{ x: number; z: number; heading: number; speed: number }> {
    return this.walkerPoints;
  }

  /** People waiting at the kerb to cross the street, or crossing it (last frame's positions). */
  public getCrossers(): ReadonlyArray<{ x: number; z: number }> {
    return this.crosserPoints;
  }

  /** Debug: how many were removed and why since the start (`inView*`: drawn in front of the camera, < 30 m / 30-80 m / farther). */
  public debugRemoved(): Readonly<Record<string, number>> {
    return { ...this.removed };
  }

  /** Debug: villagers within `r` m of (x, z), nearest first. */
  public debugList(x: number, z: number, r: number): Array<{ id: number; kind: string; mode: string; pos: [number, number, number]; d: number; umbrella: boolean; spot: string | null; street: boolean; pavement: boolean; water: boolean; leaving: boolean; group: number; act: string | null; buddy: number | null }> {
    const round = (n: number): number => Math.round(n * 100) / 100;
    return this.villagers
      .map((v) => ({
        id: v.id,
        kind: v.look.kind,
        mode: v.mode,
        pos: [round(v.x), round(v.y), round(v.z)] as [number, number, number],
        d: round(Math.hypot(v.x - x, v.z - z)),
        umbrella: v.umbrella,
        spot: v.spot ? `${v.spot.kind}:${v.spot.group}` : null,
        street: v.seg !== null,
        pavement: isOnPavement(v.x, v.z),
        water: isPointInLake(v.x, v.z) && !isOnHalnyPier(v.x, v.z),
        leaving: v.leaving,
        act: v.act,
        buddy: v.buddy?.id ?? v.partner?.id ?? null,
        group: v.mates ? v.mates.filter((m) => !m.gone).length : 0,
      }))
      .filter((e) => e.d <= r)
      .sort((a, b) => a.d - b.d);
  }

  // ------------------------------------------------------------ update

  public update(u: VillagerUpdate): void {
    const dt = Math.min(0.05, Math.max(0, u.dt));
    this.frame++;
    // A jump (map jump, Backspace, debug teleport): this crowd belongs to the old place
    const jumped = !Number.isFinite(this.lastMoverX) || Math.hypot(u.moverX - this.lastMoverX, u.moverZ - this.lastMoverZ) > 40;
    if ((jumped || u.masked === true) && this.net.revision !== getStreamedRoadsRevision()) this.net.rebuild();
    else this.net.follow(0.6);
    if (!this.spots) {
      this.spots = this.buildSpots();
      this.allSpots = this.spots.slice();
    }

    if (jumped) {
      this.dropAll();
      this.moverStill = 0;
    }
    this.lastMoverX = u.moverX;
    this.lastMoverZ = u.moverZ;

    this.boxTimer -= dt;
    if (this.boxTimer <= 0 || jumped) {
      this.boxTimer = 0.5;
      this.binBoxes(u.boxes, u.moverX, u.moverZ);
    }
    this.placeTimer -= dt;
    if (this.placeTimer <= 0 || jumped) {
      this.placeTimer = 2;
      this.refreshPlaceSpots(u.moverX, u.moverZ);
    }
    this.lampTimer -= dt;
    if (this.lampTimer <= 0 || jumped) {
      this.lampTimer = 1;
      this.lampScratch.length = 0;
      if (hasLampSource()) lampsNear(u.moverX, u.moverZ, CROWD.spawnMax + 40, this.lampScratch);
    }

    // How many people are out: daylight, fewer at dusk, a handful at night; rain keeps people in
    const sunY = Math.sin(((u.hour - 6) / 24) * Math.PI * 2);
    this.sunY = sunY;
    const daylight = THREE.MathUtils.clamp((sunY + 0.15) / 0.35, 0.16, 1);
    const rainF = 1 - 0.65 * THREE.MathUtils.clamp(u.rain, 0, 1);
    // As many people as live here: the houses around the mover; high up the mountain passes
    // (Przegibek, Żar, Kocierz) pedestrians taper off to at most a lone summit hiker in dry daylight
    const alt = getTerrainHeight(u.moverX, u.moverZ);
    const mountainF = 1 - THREE.MathUtils.smoothstep(alt, 120, 220);
    const placeF = THREE.MathUtils.clamp(this.housesNearMover / HOUSES_FULL, 0.08, 1.15);
    const baseDesired = Math.round(CROWD.base * daylight * rainF * placeF * mountainF);
    const summitHiker = mountainF < 0.1 && sunY >= 0.1 && u.rain < 0.25 && summitNear(u.moverX, u.moverZ, 350) !== null ? 1 : 0;
    this.desired = Math.min(CROWD.max, Math.max(baseDesired, summitHiker));

    // Fewer wanted than are out (dusk, rain, a quieter street): that many go home, walking off
    // to a front door or away down the street, never vanishing in front of the player
    this.chooseLeavers(u, sunY);

    // Despawn the far away; those going home (and those whose spot closed) once out of sight:
    // behind the camera, or far enough off to be a speck
    for (let i = this.villagers.length - 1; i >= 0; i--) {
      const v = this.villagers[i];
      const d = Math.hypot(v.x - u.moverX, v.z - u.moverZ);
      const dv = Math.hypot(v.x - u.viewX, v.z - u.viewZ);
      // Out of the picture: behind the camera, or well off to the side of it (outside a 63°
      // half-angle cone, wider than the view on any screen), or far enough off to be a speck
      const ahead = (v.x - u.viewX) * u.viewDirX + (v.z - u.viewZ) * u.viewDirZ;
      const hidden = u.masked === true || (dv > 8 && ahead < OUT_OF_FRAME_COS * dv) || dv > CROWD.draw * 0.8;
      const goes = v.leaving || (v.spot !== null && !this.spotOpen(v.spot, u, sunY));
      if (v.gone) this.remove(i, 'door', u); // went in at their front door (homeStep)
      else if (d > CROWD.despawn) this.remove(i, 'far', u);
      else if (goes && hidden) this.remove(i, 'hidden', u);
    }

    // Spawn: everyone at once after a jump and behind a jump's veil, while the destination's
    // streets load (near is fine then), otherwise out of sight range
    this.spawnTimer -= dt;
    const burst = jumped || u.masked === true;
    if (burst || this.spawnTimer <= 0) {
      this.spawnTimer = 0.4;
      const minR = burst ? 6 : CROWD.spawnMin;
      let attempts = jumped ? 160 : u.masked ? 40 : 6;
      while (this.villagers.length < this.desired && attempts-- > 0) {
        if (Math.random() < 0.4) this.trySpawnAtSpot(u, sunY, minR);
        else this.trySpawnWalker(u, sunY, minR);
      }
    }

    this.clock += dt;
    this.actGap = Math.max(0, this.actGap - dt);
    this.moverStill = Math.hypot(u.moverVX, u.moverVZ) < 0.6 ? this.moverStill + dt : 0;
    this.moverInTheWay =
      (isOnPavement(u.moverX, u.moverZ) && !(u.moverKind === 'foot' && isInSchoolGround(u.moverX, u.moverZ))) ||
      PEDESTRIAN_CROSSINGS.some((c) => Math.abs((u.moverX - c.x) * c.ux + (u.moverZ - c.z) * c.uz) < 3 && Math.hypot(u.moverX - c.x, u.moverZ - c.z) < c.roadWidth / 2 + 1);
    for (const v of this.villagers) this.think(v, u, dt);
    this.keepApart(dt);
    for (const f of this.flashes) {
      f.left -= dt;
      f.sprite.visible = f.left > 0;
    }

    this.collectOutputs(u);
    this.draw(u, dt);
  }

  private remove(i: number, why: RemoveReason, u: VillagerUpdate): void {
    const v = this.villagers[i];
    if (v.spot) v.spot.taken = null;
    v.gone = true;
    // The one they were out with goes in at the same door, or walks on alone
    const b = v.buddy;
    if (b) {
      v.buddy = null;
      b.buddy = null;
      if (b.mode === 'escort' && !b.gone) this.walkAlone(b, why === 'door' ? v : null);
    }
    this.villagers.splice(i, 1);
    this.removed[why]++;
    // Debug tally: was it drawn in front of the camera when it went (a door is a believable place)?
    if (why === 'door' || u.masked) return;
    const dx = v.x - u.viewX;
    const dz = v.z - u.viewZ;
    const dv = Math.hypot(dx, dz);
    const ahead = dx * u.viewDirX + dz * u.viewDirZ;
    if (dv > CROWD.draw || ahead < 0) return;
    if (ahead < OUT_OF_FRAME_COS * dv) {
      this.removed.outOfFrame++;
      return;
    }
    if (dv < 30) this.removed.inViewNear++;
    else if (dv < 80) this.removed.inViewMid++;
    else this.removed.inViewFar++;
  }

  /** Everyone out at once (a jump, `villagers('clear')`): every state they were in ends with them. */
  private dropAll(): void {
    for (const v of this.villagers) {
      if (v.spot) v.spot.taken = null;
      v.gone = true;
    }
    this.removed.jump += this.villagers.length;
    this.villagers.length = 0;
  }

  /**
   * Keeps the number out at the number wanted without anyone vanishing: when fewer are wanted,
   * that many are sent home (the ones whose spot has closed first, then walkers, then the others),
   * and when more are wanted again those still walking off change their minds.
   */
  private chooseLeavers(u: VillagerUpdate, sunY: number): void {
    let staying = 0;
    for (const v of this.villagers) if (!v.leaving) staying++;
    if (staying > this.desired) {
      const cands = this.villagers.filter((v) => !v.leaving);
      const rank = (v: Villager): number =>
        (v.spot && !this.spotOpen(v.spot, u, sunY) ? 0 : 10) +
        (v.mode === 'walk' || v.mode === 'waitCross' || v.mode === 'cross' ? 0 : 5) +
        // the farther from the player, the sooner (they are out of sight sooner)
        -Math.min(4.9, Math.hypot(v.x - u.moverX, v.z - u.moverZ) / 40);
      cands.sort((a, b) => rank(a) - rank(b));
      for (let k = 0; k < staying - this.desired && k < cands.length; k++) this.startLeaving(cands[k], u);
    } else if (staying < this.desired) {
      // Wanted again: someone still walking down the street stays out after all
      let need = this.desired - staying;
      for (const v of this.villagers) {
        if (need <= 0) break;
        if (v.leaving && v.mode === 'walk') {
          v.leaving = false;
          v.leaveTime = 0;
          need--;
        }
      }
    }
    for (const v of this.villagers) if (v.leaving) v.leaveTime += u.dt;
  }

  private startLeaving(v: Villager, u: VillagerUpdate): void {
    v.leaving = true;
    v.leaveTime = 0;
    v.doorWait = rand(0.5, 2.5);
    // Home is somewhere off down the street, away from the player, unless a door turns up first
    if (v.mode === 'walk' && v.seg && (u.moverX - v.x) * v.seg.ux * v.dir + (u.moverZ - v.z) * v.seg.uz * v.dir > 0) v.dir = -v.dir as 1 | -1;
    if (v.mode === 'chat' || v.mode === 'stand' || v.mode === 'sit' || v.mode === 'fish' || v.mode === 'wander' || v.mode === 'return') this.leaveSpot(v);
  }

  // ------------------------------------------------------------ places

  private buildSpots(): Spot[] {
    const spots: Spot[] = [];
    // Bus stop bench: any time of day, sheltered from the rain
    // (the stops of the street furniture come with their seats through lifePlaces.ts; these are
    // the benches no registered stop owns)
    BUS_STOP_SEATS.filter((seat) => !isBusStopSeat(seat)).forEach((seat, i) => {
      spots.push({ kind: 'sit', x: seat.x, z: seat.z, y: seat.y, heading: seat.heading, group: `bus${i}`, from: 5, to: 23.5, maxRain: 1, night: true, taken: null });
    });

    // Football bleachers (spectators), the touchline and kids on the pitch: daytime, dry
    const fp = FOOTBALL_PITCH;
    const bleacherZ = -(fp.halfW + 1.5);
    for (const [lx, tier] of [[-5.2, 0], [-4.4, 0], [1.5, 0], [4.8, 1], [5.6, 1], [-1.2, 1], [2.8, 2]] as const) {
      const [x, z] = fp.toWorld(lx, bleacherZ - tier * 0.65 + 0.06);
      spots.push({ kind: 'sit', x, z, y: fp.padY + 0.57 + tier * 0.45, heading: fp.rot + Math.PI, group: `bleachers${lx}`, from: 9, to: 19.5, maxRain: 0.2, night: false, taken: null });
    }
    for (const lx of [-14, 11]) {
      const [x, z] = fp.toWorld(lx, -(fp.halfW - 2.2));
      spots.push({ kind: 'stand', x, z, y: NaN, heading: fp.rot + Math.PI, group: `touchline${lx}`, from: 9, to: 19.5, maxRain: 0.2, night: false, taken: null });
    }
    for (let k = 0; k < 4; k++) {
      const [x, z] = fp.toWorld(rand(-20, 20), rand(-12, 12));
      spots.push({ kind: 'wander', x, z, y: NaN, heading: 0, group: `pitch${k}`, from: 10, to: 19, maxRain: 0.15, night: false, taken: null, area: { halfL: fp.fieldLength / 2 - 4, halfW: fp.fieldWidth / 2 - 4 }, kindOfPerson: 'kid' });
    }

    // The school's ground: kids on the small blue court (the red one is left free for a game),
    // someone on the benches round both
    for (const k of [-1, 1]) {
      const [x, z] = schoolToWorld(SMALL_COURT.u + k * 4.5, SMALL_COURT.v);
      spots.push({ kind: 'wander', x, z, y: NaN, heading: 0, group: `school${k}`, from: 8, to: 19, maxRain: 0.15, night: false, taken: null, world: true, area: { halfL: 3.8, halfW: 3.8 }, kindOfPerson: 'kid' });
    }
    SCHOOL_BENCHES.forEach((b, i) => {
      if (i % 3 === 0) spots.push({ kind: 'sit', ...b, group: `school-bench${i}`, from: 8, to: 20, maxRain: 0.15, night: false, taken: null });
    });

    // Tawerna u Jerrego: people watching the match under the roof, others looking at the lake
    const open = { from: TERRACE_HOURS[0], to: TERRACE_HOURS[1] - 0.5, night: true, taken: null };
    TERRACE_SEATS.forEach((s, i) => {
      spots.push({ ...s, ...open, kind: 'sit', group: `terrace${i}`, maxRain: 1 });
    });
    TERRACE_STANDS.forEach((s, i) => {
      spots.push({ ...s, ...open, kind: 'stand', y: NaN, group: `terrace-stand${i}`, maxRain: 1 });
    });
    TAVERN_LAKE_SEATS.forEach((s, i) => {
      spots.push({ ...s, ...open, kind: 'sit', group: `tavern-lake${i}`, to: 21, maxRain: 0.15 });
    });

    // Halny pier: anglers at the edges, someone looking out over the lake
    // Only where there is open water beside the deck (part of the pier lies on the bank)
    const p = HALNY_PIER;
    const edge = p.halfWidth - 0.55;
    const wet: Array<[number, number]> = [];
    for (let x = p.xStart + 3; x <= p.xEnd - 1; x += 3) {
      for (const side of [-1, 1]) {
        if (isPointInLake(x, p.z + side * (p.halfWidth + 1.5)) && isPointInLake(x, p.z + side * (p.halfWidth + 4))) wet.push([x, side]);
      }
    }
    // Spread the anglers out along the wet stretch, the last place to stand and look out
    const picks = wet.length >= 4 ? [0.85, 0.55, 0.3, 0.7].map((f) => wet[Math.floor(f * (wet.length - 1))]) : wet;
    picks.forEach(([x, side], i) => {
      const view = i === 3;
      spots.push({
        kind: view ? 'stand' : 'fish',
        x,
        z: p.z + side * (view ? edge - 0.3 : edge),
        y: NaN,
        heading: side < 0 ? 0 : Math.PI,
        group: view ? 'pierView' : `pier${x}`,
        from: view ? 8 : 5,
        to: 21.5,
        maxRain: view ? 0.25 : 0.5,
        night: false,
        taken: null,
        kindOfPerson: view ? undefined : 'angler',
      });
    });

    // Shoppers outside Dino on the forecourt (the other shops, the church, the school and the fire
    // station come from the named places, lifePlaces.ts, the same way everywhere on the map)
    const [dx, dz] = DINO_OSP_PLAZA.toWorld(-8, 19.6);
    this.chatGroup(spots, 'dino', dx, dz, 2, true);
    return spots;
  }

  /**
   * Gathering spots from the places around the mover (lifePlaces.ts: bus stops, churches, shops,
   * beaches, piers, village meeting points), made once per place and kept while in range.
   */
  private refreshPlaceSpots(mx: number, mz: number): void {
    if (lifePlacesRevision() !== this.placeRev) {
      this.placeRev = lifePlacesRevision();
      for (const [id, list] of this.placeSpots) if (!list.some((sp) => sp.taken)) this.placeSpots.delete(id);
    }
    const moved = !Number.isFinite(this.placeX) || Math.hypot(mx - this.placeX, mz - this.placeZ) > 15;
    if (moved) {
      this.placeX = mx;
      this.placeZ = mz;
    }
    const places = this.placeScratch;
    places.length = 0;
    placesNear(mx, mz, CROWD.spawnMax + 60, places);
    for (const pl of places) {
      if (this.placeSpots.has(pl.id)) continue;
      const made = this.spotsForPlace(pl);
      // Not laid out yet (its street not loaded): tried again on the next refresh
      if (made) this.placeSpots.set(pl.id, made);
    }
    for (const [id, list] of this.placeSpots) {
      if (list.some((sp) => sp.taken)) continue;
      if (Math.hypot(list[0]?.x - mx, list[0]?.z - mz) > 700 || list.length === 0) this.placeSpots.delete(id);
    }
    const all = this.spots ? this.spots.slice() : [];
    for (const list of this.placeSpots.values()) for (const sp of list) all.push(sp);
    this.allSpots = all;
  }

  private chatGroup(out: Spot[], key: string, lx: number, lz: number, members: number, night: boolean, from = 7): void {
    for (let m = 0; m < members; m++) {
      const a = (m / members) * Math.PI * 2 + 0.4;
      const x = lx + Math.cos(a) * 0.62;
      const z = lz + Math.sin(a) * 0.62;
      out.push({ kind: 'chat', x, z, y: NaN, heading: Math.atan2(x - lx, z - lz), group: key, from, to: night ? 22 : 20.5, maxRain: 0.35, night, taken: null });
    }
  }

  /** The spots of one place, or null while the street it is on is not loaded. */
  private spotsForPlace(pl: LifePlace): Spot[] | null {
    const out: Spot[] = [];
    const hash = [...pl.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
    const members = 2 + (Math.abs(hash) % 2);
    switch (pl.kind) {
      case 'busStop': {
        if (pl.seats?.length) {
          pl.seats.forEach((seat, k) => {
            out.push({ kind: 'sit', x: seat.x, z: seat.z, y: seat.y, heading: seat.heading, group: `bus:${pl.id}:${k}`, from: 5, to: 23.5, maxRain: 1, night: true, taken: null });
          });
          return out;
        }
        const near = this.net.nearest(pl.x, pl.z, 40);
        if (!near) return null;
        const cx = near.seg.x1 + near.seg.ux * near.s;
        const cz = near.seg.z1 + near.seg.uz * near.s;
        const heading = pl.heading ?? Math.atan2(-(cx - pl.x), -(cz - pl.z));
        for (let k = 0; k < 2; k++) {
          out.push({ kind: 'stand', x: pl.x + near.seg.ux * (k - 0.5) * 1.6, z: pl.z + near.seg.uz * (k - 0.5) * 1.6, y: NaN, heading, group: `bus:${pl.id}:${k}`, from: 5, to: 22.5, maxRain: 1, night: true, taken: null });
        }
        return out;
      }
      case 'church':
      case 'shop':
      case 'school':
      case 'civic':
      case 'restaurant': {
        // On the place's side of its street, on the pavement or the verge (as in the core)
        const near = this.net.nearest(pl.x, pl.z, 60);
        if (!near) return null;
        const { seg, s } = near;
        const cx = seg.x1 + seg.ux * s;
        const cz = seg.z1 + seg.uz * s;
        const side = (pl.x - cx) * -seg.uz + (pl.z - cz) * seg.ux >= 0 ? 1 : -1;
        const off = seg.halfW + (seg.pavement ? 1.4 : 1.7);
        const gx = cx - seg.uz * off * side;
        const gz = cz + seg.ux * off * side;
        if (isPointInLake(gx, gz)) return out;
        this.chatGroup(out, `${pl.kind}:${pl.id}`, gx, gz, members, pl.kind !== 'school', pl.kind === 'church' ? 8 : 7);
        return out;
      }
      case 'square': {
        // A corner of the junction, off the asphalt
        const near = this.net.nearest(pl.x, pl.z, 25);
        if (!near) return null;
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2 + 0.39 + (Math.abs(hash) % 7) * 0.1;
          const d = near.seg.halfW + 6;
          const gx = pl.x + Math.cos(a) * d;
          const gz = pl.z + Math.sin(a) * d;
          const n2 = this.net.nearest(gx, gz, 30);
          if (n2 && n2.d < n2.seg.halfW + 1.4) continue;
          if (isPointInLake(gx, gz) || isOnDamStructure(gx, gz) || getBridgeDeckHeight(gx, gz) !== null) continue;
          this.chatGroup(out, `jn:${pl.id}`, gx, gz, members, true);
          return out;
        }
        return out;
      }
      case 'beach':
      case 'pier': {
        // The water's edge: the nearest open water, then back to the last dry ground
        let wx = pl.waterX ?? NaN;
        let wz = pl.waterZ ?? NaN;
        let sx = pl.x;
        let sz = pl.z;
        if (!Number.isFinite(wx)) {
          let best = Infinity;
          for (let r = 0; r <= 240 && best === Infinity; r += 12) {
            for (let k = 0; k < 24; k++) {
              const a = (k / 24) * Math.PI * 2;
              const x = pl.x + Math.cos(a) * r;
              const z = pl.z + Math.sin(a) * r;
              if (isPointInLake(x, z) && isPointInLake(x + Math.cos(a) * 15, z + Math.sin(a) * 15)) {
                best = r;
                wx = Math.cos(a);
                wz = Math.sin(a);
                sx = x;
                sz = z;
                break;
              }
            }
          }
          // Nobody bathes or fishes in the power station's reservoir on Żar
          if (best === Infinity || waterBodyAt(sx, sz) === 'zar') return out;
          // back onto dry land
          let g = 0;
          while (isPointInLake(sx, sz) && g++ < 60) {
            sx -= wx * 2;
            sz -= wz * 2;
          }
        }
        const look = Math.atan2(-wx, -wz);
        const rx = -wz;
        const rz = wx;
        if (pl.kind === 'pier') {
          for (let k = 0; k < 2; k++) out.push({ kind: 'fish', x: sx + rx * (k * 3 - 1.5), z: sz + rz * (k * 3 - 1.5), y: NaN, heading: look, group: `pier:${pl.id}:${k}`, from: 5, to: 21.5, maxRain: 0.5, night: false, taken: null, kindOfPerson: 'angler' });
          return out;
        }
        const bx = sx - wx * 4;
        const bz = sz - wz * 4;
        for (let k = 0; k < 2; k++) out.push({ kind: 'stand', x: bx + rx * (k * 5 - 2.5), z: bz + rz * (k * 5 - 2.5), y: NaN, heading: look, group: `beach:${pl.id}:${k}`, from: 9, to: 20, maxRain: 0.15, night: false, taken: null });
        for (let k = 0; k < 3; k++) out.push({ kind: 'wander', x: bx - wx * 3 + rx * (k * 6 - 6), z: bz - wz * 3 + rz * (k * 6 - 6), y: NaN, heading: look, group: `beachw:${pl.id}:${k}`, from: 10, to: 19.5, maxRain: 0.1, night: false, taken: null, area: { halfL: 7, halfW: 7 }, world: true });
        return out;
      }
    }
    return out;
  }

  private spotOpen(s: Spot, u: VillagerUpdate, sunY: number): boolean {
    if (u.rain > s.maxRain) return false;
    if (this.matchOn) {
      if (s.group.startsWith('pitch')) return false;
      // Under the floodlights people stay to watch into the evening
      if (isStand(s)) return u.hour >= s.from && u.hour < 22.5;
    }
    const h = u.hour;
    if (h < s.from || h >= s.to) return false;
    if (sunY < 0.02 && !s.night) return false;
    return true;
  }

  // ------------------------------------------------------------ spawning

  /** Is (x, z) lit after dark: near a street lamp (the core's, a lamp source's), or, where no lamp source exists yet, a built-up street. */
  private isLit(x: number, z: number, lamps: readonly THREE.Vector3[]): boolean {
    if (hasLampSource()) {
      // The lamps around the mover (refreshed with each spawn round from the lamp sources)
      for (const l of this.lampScratch) {
        if (Math.abs(l.x - x) < 26 && Math.abs(l.z - z) < 26 && Math.hypot(l.x - x, l.z - z) < 26) return true;
      }
      return false;
    }
    for (const l of lamps) {
      if (Math.abs(l.x - x) < 26 && Math.abs(l.z - z) < 26 && Math.hypot(l.x - x, l.z - z) < 26) return true;
    }
    // No lamp data (lifePlaces.ts): the built-up streets are the lit ones
    return this.housesNear(x, z, 45) >= 3;
  }

  private placeAllowed(x: number, z: number, night: boolean, lamps: readonly THREE.Vector3[]): boolean {
    if (isPointInLake(x, z)) return false;
    // Not on the track (walkers do cross it at a level crossing, they are just never put down there)
    if (onRailway(x, z)) return false;
    // Not on Zapora w Tresnej's faces or in its spillway chute (the crest road's verges are fine)
    if (isOnDamStructure(x, z)) return false;
    if (onExpresswayLevel(x, z)) return false;
    // After dark people keep to the lit streets
    if (night && !this.isLit(x, z, lamps)) return false;
    return true;
  }

  /** Houses within `r` m of (x, z) (r ≤ ~60: the 40 m bins around the point). */
  private housesNear(x: number, z: number, r: number): number {
    let n = 0;
    const c0x = Math.floor((x - r) / HOUSE_CELL);
    const c1x = Math.floor((x + r) / HOUSE_CELL);
    const c0z = Math.floor((z - r) / HOUSE_CELL);
    const c1z = Math.floor((z + r) / HOUSE_CELL);
    for (let cx = c0x; cx <= c1x; cx++) for (let cz = c0z; cz <= c1z; cz++) n += this.houseGrid.get((cx + 4096) * 8192 + (cz + 4096)) ?? 0;
    return n;
  }

  private clearOfSolids(x: number, z: number, pad: number): boolean {
    if (this.solidAt(x, z, pad)) return false;
    for (const v of this.villagers) if (Math.abs(v.x - x) < 1.1 && Math.abs(v.z - z) < 1.1) return false;
    return true;
  }

  /** Distance from (x, z) to a guardrail segment. */
  private static railDist(x: number, z: number, r: RailSeg): number {
    const dx = r.bx - r.ax;
    const dz = r.bz - r.az;
    const t = THREE.MathUtils.clamp(((x - r.ax) * dx + (z - r.az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    return Math.hypot(x - r.ax - dx * t, z - r.az - dz * t);
  }

  /** A static solid (box or guardrail) within `pad` m of (x, z). */
  private solidAt(x: number, z: number, pad: number): boolean {
    const key = this.boxKey(x, z);
    const list = this.boxGrid.get(key);
    if (list) {
      for (const b of list) if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) return true;
    }
    const rails = this.railGrid.get(key);
    if (rails) for (const r of rails) if (VillagerSystem.railDist(x, z, r) < r.halfThick + pad) return true;
    return false;
  }

  /**
   * Would a step from (x0, z0) to (x1, z1) take the body into a solid? Only solids it is not
   * already touching count, so someone getting up from a bench (whose seat is a collider) or
   * caught by a solid that streamed in round them can always step out.
   */
  private stepBlocked(x0: number, z0: number, x1: number, z1: number, r: number): boolean {
    const key = this.boxKey(x1, z1);
    const list = this.boxGrid.get(key);
    if (list) {
      for (const b of list) {
        if (!(x1 > b.minX - r && x1 < b.maxX + r && z1 > b.minZ - r && z1 < b.maxZ + r)) continue;
        if (!(x0 > b.minX - r && x0 < b.maxX + r && z0 > b.minZ - r && z0 < b.maxZ + r)) return true;
      }
    }
    const rails = this.railGrid.get(key);
    if (rails) {
      for (const rl of rails) {
        const lim = rl.halfThick + r;
        if (VillagerSystem.railDist(x1, z1, rl) < lim && VillagerSystem.railDist(x0, z0, rl) >= lim) return true;
      }
    }
    return false;
  }

  /** Is the straight line from (x0, z0) to (x1, z1) free of solids for a body (solids touching the start excepted)? */
  private pathClear(x0: number, z0: number, x1: number, z1: number, r = BODY_R): boolean {
    const d = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(d / 0.25));
    let px = x0;
    let pz = z0;
    for (let k = 1; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n;
      const z = z0 + ((z1 - z0) * k) / n;
      if (this.stepBlocked(px, pz, x, z, r)) return false;
      px = x;
      pz = z;
    }
    return true;
  }

  /**
   * Moves a villager by (dx, dz), never into a solid: the whole step, else sliding along it
   * (one axis), else not at all. Returns the fraction of the step made; `stuck` counts the time
   * they could not go where they meant to.
   */
  private stepBy(v: Villager, dx: number, dz: number, dt: number): number {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return 1;
    let made = 0;
    if (!this.stepBlocked(v.x, v.z, v.x + dx, v.z + dz, BODY_R)) {
      v.x += dx;
      v.z += dz;
      made = 1;
    } else if (Math.abs(dx) > 1e-4 && !this.stepBlocked(v.x, v.z, v.x + dx, v.z, BODY_R)) {
      v.x += dx;
      made = Math.abs(dx) / len;
    } else if (Math.abs(dz) > 1e-4 && !this.stepBlocked(v.x, v.z, v.x, v.z + dz, BODY_R)) {
      v.z += dz;
      made = Math.abs(dz) / len;
    }
    if (made < 0.5) v.stuck += dt;
    else v.stuck = Math.max(0, v.stuck - dt * 2);
    return made;
  }

  private trySpawnWalker(u: VillagerUpdate, sunY: number, minR: number): void {
    const a = Math.random() * Math.PI * 2;
    const r = rand(minR, CROWD.spawnMax);
    const px = u.moverX + Math.cos(a) * r;
    const pz = u.moverZ + Math.sin(a) * r;
    const near = this.net.nearest(px, pz, 30);
    if (!near) return;
    const { seg } = near;
    const s = near.s;
    const cx = seg.x1 + seg.ux * s;
    const cz = seg.z1 + seg.uz * s;
    if (getBridgeDeckHeight(cx, cz) !== null) return;
    const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    // On a pavement where there is one; else on the left, facing the oncoming traffic
    const side = pickSide(seg, dir);
    const x = cx - seg.uz * offOn(seg, side) * side;
    const z = cz + seg.ux * offOn(seg, side) * side;
    if (Math.hypot(x - u.moverX, z - u.moverZ) < minR) return;
    if (isPointInLake(cx, cz)) return;

    if (!this.placeAllowed(x, z, sunY < 0.02, u.lamps)) return;
    // People walk where people live: the more houses along this street, the likelier
    const houses = this.housesNear(x, z, 60);
    const highMountain = getTerrainHeight(x, z) > 160;
    const nearPass = summitNear(x, z, 350) !== null;
    let kind: Kind;
    if (highMountain || (houses < 2 && nearPass)) {
      // High mountain roads (Przegibek, Żar, Kocierz): at most one lone hiker near the summit in dry daylight
      if (!nearPass || sunY < 0.1 || u.rain > 0.25) return;
      if (this.villagers.filter((v) => v.look.kind === 'hiker').length >= 1) return;
      kind = 'hiker';
    } else {
      if (Math.random() > THREE.MathUtils.clamp(houses / 6, 0.12, 1)) return;
      const roll = Math.random();
      kind = roll < 0.22 ? 'elder' : roll < 0.3 && sunY > 0.1 ? 'kid' : 'adult';
    }
    if (!this.clearOfSolids(x, z, 0.35)) return;

    const v = this.makeVillager(kind, x, z);
    v.seg = seg;
    v.s = s;
    v.dir = dir;
    v.side = side;
    v.mode = 'walk';
    v.heading = Math.atan2(-seg.ux * dir, -seg.uz * dir);
    v.crossCooldown = rand(2, 8);
    v.jaywalkCooldown = rand(45, 120);
    this.villagers.push(v);

    // Some are out together: a couple, friends, a child with a grown-up (not a lone mountain hiker)
    if (highMountain || kind === 'hiker' || this.villagers.length >= this.desired || Math.random() > (kind === 'kid' ? 0.7 : 0.22)) return;
    const bx = x - seg.uz * side * 0.62;
    const bz = z + seg.ux * side * 0.62;
    if (this.solidAt(bx, bz, 0.3) || isPointInLake(bx, bz)) return;
    const other: Kind = kind === 'kid' ? 'adult' : kind === 'adult' && Math.random() < 0.2 ? 'kid' : kind;
    const b = this.makeVillager(other, bx, bz);
    b.mode = 'escort';
    b.heading = v.heading;
    b.buddy = v;
    v.buddy = b;
    v.look.pace = Math.min(v.look.pace, b.look.pace);
    this.villagers.push(b);
  }

  private trySpawnAtSpot(u: VillagerUpdate, sunY: number, minR: number): void {
    const spots = this.allSpots;
    // A random free, open spot in range (a whole chat group comes together)
    const start = Math.floor(Math.random() * spots.length);
    for (let k = 0; k < spots.length; k++) {
      const spot = spots[(start + k) % spots.length];
      if (spot.taken || !this.spotOpen(spot, u, sunY)) continue;
      const d = Math.hypot(spot.x - u.moverX, spot.z - u.moverZ);
      if (d < minR || d > CROWD.spawnMax) continue;
      if (spot.kind === 'chat' && sunY < 0.02 && !this.placeAllowed(spot.x, spot.z, true, u.lamps)) continue;
      if (getTerrainHeight(spot.x, spot.z) > 160) continue;
      if (onRailway(spot.x, spot.z) || onExpresswayLevel(spot.x, spot.z)) continue;
      // A meeting point at a junction is one only where people live
      if (spot.group.startsWith('jn') && this.housesNear(spot.x, spot.z, 50) < 4) continue;
      // Who can stand there (checked before anyone of the group is put down, so the group's own
      // members never block each other). Furniture people sit on is a collider itself: seats are
      // not checked against solids
      const members = (spot.kind === 'chat' ? spots.filter((s) => s.group === spot.group && !s.taken) : [spot]).filter(
        (m) => (m.kind === 'sit' || this.clearOfSolids(m.x, m.z, 0.25)) && !(isPointInLake(m.x, m.z) && !isOnHalnyPier(m.x, m.z)) && !onExpresswayLevel(m.x, m.z),
      );
      if (members.length === 0) continue;
      // A chat takes two: a group comes out whole (or as two of three) or not at all, within the
      // number wanted
      const room = this.desired - this.villagers.length;
      if (spot.kind === 'chat' && (members.length < 2 || room < 2)) continue;
      const n = Math.min(members.length, Math.max(1, room));
      const mates: Villager[] | null = spot.kind === 'chat' ? [] : null;
      for (let mi = 0; mi < n; mi++) {
        const m = members[mi];
        const roll = Math.random();
        const kind: Kind = m.kindOfPerson ?? (roll < 0.3 ? 'elder' : 'adult');
        const v = this.makeVillager(kind, m.x, m.z);
        v.spot = m;
        m.taken = v;
        v.mode = m.kind === 'wander' ? 'wander' : m.kind;
        v.heading = m.heading;
        v.timer = m.group.startsWith('bus') ? rand(25, 110) : rand(3, 8);
        if (m.kind === 'wander' && m.world) v.look.pace = rand(0.9, 1.3); // a stroll on the beach
        v.tx = m.x;
        v.tz = m.z;
        if (mates) {
          mates.push(v);
          v.mates = mates;
        }
        this.villagers.push(v);
      }
      return;
    }
  }

  private makeVillager(kind: Kind, x: number, z: number): Villager {
    const look = makeLook(kind);
    return {
      id: this.nextId++,
      look,
      x,
      // Put down on the ground (spawns keep off bridge decks): under a viaduct, not on it
      y: this.ground(x, z, false, getTerrainHeight(x, z)),
      z,
      heading: 0,
      speed: 0,
      mode: 'stand',
      resume: 'stand',
      seg: null,
      s: 0,
      dir: 1,
      side: 1,
      detour: 0,
      detourTarget: 0,
      blocked: false,
      avoidTimer: Math.random() * 0.2,
      waitTime: 0,
      crossCooldown: 6,
      jaywalkCooldown: rand(45, 120),
      crossFrom: 0,
      crossTo: 0,
      spot: null,
      timer: 0,
      tx: x,
      tz: z,
      startle: 0,
      umbrella: false,
      phase: Math.random() * Math.PI * 2,
      idle: Math.random() * 10,
      gesture: 0,
      headTarget: 0,
      latSeg: null,
      latS: 0,
      latSide: 0,
      latOff: 0,
      j: new Float32Array(J_COUNT),
      animSkip: Math.floor(Math.random() * 3),
      leaving: false,
      leaveTime: 0,
      door: null,
      doorWait: 0,
      stuck: 0,
      mates: null,
      gone: false,
      likes: kind === 'angler' || kind === 'kid' ? 'none' : (() => {
        const r = Math.random();
        const cross = kind === 'elder' ? 0.42 : 0.24;
        return r < cross ? 'angry' : r < cross + 0.36 ? 'photo' : 'none';
      })(),
      act: null,
      actTime: 0,
      actLength: 0,
      atCar: false,
      furious: false,
      shot: false,
      noticeIn: rand(1, 9),
      greetIn: rand(0, 6),
      gaze: 0,
      gazeDelay: 0,
      gazeX: 0,
      gazeZ: 0,
      buddy: null,
      partner: null,
      meetIn: rand(5, 30),
    };
  }

  // ------------------------------------------------------------ behaviour

  private isOnAnyRoad(x: number, z: number): boolean {
    if (isPointInPlaza(x, z) || isOnJunctionArea(x, z, 0.15)) return true;
    // The walk network's grid holds the core roads and every loaded chunk's (padded 12 m, wider
    // than any half carriageway): one cell instead of every streamed segment on the map
    const list = this.net.grid.get(`${Math.floor(x / NET_CELL)},${Math.floor(z / NET_CELL)}`);
    if (list) {
      for (const r of list) {
        if (pointToSegmentDistance(x, z, r.x1, r.z1, r.x2, r.z2) < r.halfW + 0.15) return true;
      }
    }
    return false;
  }

  /** `levelY`: the villager's own height, so one walking under a viaduct stays on the ground. */
  private ground(x: number, z: number, onRoad: boolean, levelY?: number): number {
    if (isOnHalnyPier(x, z)) return getPierDeckHeight(x);
    const deck = getBridgeDeckHeight(x, z, levelY);
    if (deck !== null) return deck;
    const roadLift = onRoad || this.isOnAnyRoad(x, z) ? ROAD_SURFACE_LIFT.secondary + 0.015 : 0;
    return getTerrainHeight(x, z) + Math.max(getRaisedSurfaceLift(x, z), roadLift);
  }

  private think(v: Villager, u: VillagerUpdate, dt: number): void {
    v.idle += dt;
    v.startle = Math.max(0, v.startle - dt * 0.9);
    // An umbrella goes up when it rains and comes down when it stops (not under a shelter or the Tawerna's roof)
    const sheltered = v.spot !== null && (v.spot.group.startsWith('bus') || v.spot.group.startsWith('terrace'));
    v.umbrella = v.look.carriesUmbrella && u.rain > 0.2 && !sheltered && v.mode !== 'fish' && v.mode !== 'wander' && v.mode !== 'dodge';

    if (v.mode !== 'dodge' && v.mode !== 'sit') this.checkDodge(v, u);
    this.notice(v, u, dt);
    if (this.perform(v, u, dt)) return; // stopped for a picture, or to shake a fist

    switch (v.mode) {
      case 'escort':
        this.escortStep(v, dt);
        break;
      case 'meet':
        this.meetStep(v, dt);
        break;
      case 'walk':
        this.walk(v, u, dt);
        break;
      case 'waitCross':
        this.waitToCross(v, u, dt);
        break;
      case 'cross':
        this.crossStep(v, u, dt);
        break;
      case 'dodge':
        this.dodgeStep(v, dt);
        break;
      case 'return':
        this.returnStep(v, dt);
        break;
      case 'home':
        this.homeStep(v, dt);
        break;
      case 'wander':
        if (v.spot && !this.spotOpen(v.spot, u, this.sunY) && Math.random() < dt * 0.3) this.leaveSpot(v);
        else this.wanderStep(v, dt);
        break;
      case 'sit':
        v.speed = 0;
        v.y = v.spot ? v.spot.y : v.y;
        // Done waiting at the bus stop: get up and walk off
        v.timer -= dt;
        if (v.timer <= 0 && (v.spot?.group.startsWith('bus') || (v.spot && !this.spotOpen(v.spot, u, this.sunY)))) this.leaveSpot(v);
        break;
      default:
        // chat / stand / fish: stay put, look around, talk with the hands
        v.speed = 0;
        // Nobody left to talk to (the others went home or out of range): they go too
        if (v.mode === 'chat' && !this.hasMate(v)) {
          v.mates = null;
          this.leaveSpot(v);
          if (v.mode === 'chat') v.mode = 'stand'; // nowhere to walk off to: they stand and look about
          return;
        }
        // The place closes (evening, rain) while they are in sight: they walk off
        if (v.spot && !this.spotOpen(v.spot, u, this.sunY) && v.timer <= 0 && Math.random() < 0.3) {
          this.leaveSpot(v);
          return;
        }
        v.heading = this.turnToward(v.heading, v.spot ? v.spot.heading : v.heading, dt * 3);
        v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 12);
        v.timer -= dt;
        if (v.timer <= 0) {
          v.timer = rand(2, 6);
          v.headTarget = rand(-0.7, 0.7);
        }
        if (v.mode === 'chat' && v.mates) this.talk(v, v.mates);
        else v.gesture = 0;
    }
  }

  // ------------------------------------------------------------ with the player and each other

  /** Angle (relative to where they face, left +) of a point. */
  private bearing(v: Villager, x: number, z: number): number {
    let a = Math.atan2(-(x - v.x), -(z - v.z)) - v.heading;
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  /** No house between them and (x, z). */
  private sees(v: Villager, x: number, z: number): boolean {
    const d = Math.hypot(x - v.x, z - v.z);
    for (let t = 1; t < d - 1; t += 1) {
      const px = v.x + ((x - v.x) * t) / d;
      const pz = v.z + ((z - v.z) * t) / d;
      for (const b of this.boxGrid.get(this.boxKey(px, pz)) ?? []) {
        if (b.topY !== undefined && px > b.minX && px < b.maxX && pz > b.minZ && pz < b.maxZ) return false;
      }
    }
    return true;
  }

  private lookAt(v: Villager, x: number, z: number, seconds: number, delay = 0): void {
    v.gazeX = x;
    v.gazeZ = z;
    v.gaze = Math.max(v.gaze, seconds);
    v.gazeDelay = delay;
  }

  /** Something loud at (x, z), a horn or a crash: heads turn. */
  public hear(x: number, z: number, radius: number): void {
    for (const v of this.villagers) {
      const d = Math.hypot(v.x - x, v.z - z);
      if (d < radius && v.mode !== 'cross' && v.mode !== 'dodge' && Math.random() < 1.15 - d / radius) this.lookAt(v, x, z, rand(1.5, 3.5), rand(0.1, 0.5));
    }
  }

  private gesture(v: Villager, act: Gesture, seconds: number, atCar = false): void {
    v.act = act;
    v.actTime = 0;
    v.actLength = seconds;
    v.atCar = atCar;
    v.shot = false;
  }

  /** Can this one stop for a moment and turn round (not mid-street, not on the way in, hands free)? */
  private canStop(v: Villager): boolean {
    return v.mode === 'walk' || v.mode === 'escort' || v.mode === 'meet' || v.mode === 'chat' || v.mode === 'stand' || v.mode === 'sit' || v.mode === 'wander';
  }

  /** Debug: the nearest one who can does this gesture at the mover now. */
  public react(act: 'photo' | 'angry' | 'wave', x: number, z: number): number | null {
    let best: Villager | null = null;
    for (const v of this.villagers) {
      if (!this.canStop(v) || v.mode === 'sit' || v.act || (act === 'photo' && v.umbrella)) continue;
      if (!best || Math.hypot(v.x - x, v.z - z) < Math.hypot(best.x - x, best.z - z)) best = v;
    }
    if (best) this.gesture(best, act, act === 'wave' ? 2 : 4, act !== 'wave');
    return best?.id ?? null;
  }

  /**
   * An arcade match begins or ends on the pitch, behind a veil: the kids kicking about there
   * watch from beside it (or go home), and have the pitch back afterwards.
   */
  public setMatch(on: boolean): void {
    if (on === this.matchOn) return;
    this.matchOn = on;
    const move = (v: Villager, to: Spot): void => {
      if (v.spot) v.spot.taken = null;
      v.spot = to;
      to.taken = v;
      v.mode = to.kind;
      v.x = v.tx = to.x;
      v.z = v.tz = to.z;
      v.y = Number.isFinite(to.y) ? to.y : this.ground(to.x, to.z, false, v.y);
      v.heading = to.heading;
      v.timer = rand(2, 5);
      v.speed = v.stuck = 0;
    };
    if (on) {
      const free = (this.spots ?? []).filter((s) => isStand(s) && !s.taken);
      for (let i = this.villagers.length - 1; i >= 0; i--) {
        const v = this.villagers[i];
        if (!v.spot?.group.startsWith('pitch')) continue;
        const from = v.spot;
        const to = free.pop();
        if (!to) {
          from.taken = null;
          v.spot = null;
          v.gone = true;
          this.villagers.splice(i, 1);
          continue;
        }
        this.benched.push({ v, from, to });
        move(v, to);
      }
    } else {
      for (const { v, from, to } of this.benched) if (v.spot === to && !v.gone && !from.taken) move(v, from);
      this.benched.length = 0;
    }
  }

  /** A goal: most of those watching throw their arms up (on the Tawerna's terrace, or beside the pitch). */
  public cheer(place: 'terrace' | 'pitch' = 'terrace', share = 0.75): void {
    for (const v of this.villagers) {
      if (!v.spot || !(place === 'pitch' ? isStand(v.spot) : v.spot.group.startsWith('terrace'))) continue;
      if (v.act || v.umbrella || Math.random() > share) continue;
      if (v.mode === 'sit' || v.mode === 'stand') this.gesture(v, 'cheer', 1.8 + Math.random() * 1.4);
    }
  }

  /** What they make of the player near them. */
  private notice(v: Villager, u: VillagerUpdate, dt: number): void {
    v.noticeIn -= dt;
    v.greetIn -= dt;
    v.meetIn -= dt;
    if (v.gazeDelay > 0) v.gazeDelay -= dt;
    else v.gaze = Math.max(0, v.gaze - dt);
    if (v.act || v.mode === 'dodge' || u.masked) return;
    const d = Math.hypot(u.moverX - v.x, u.moverZ - v.z);
    if (d > 11) return;

    if (u.moverKind === 'foot') {
      // Someone on foot: a look, and often a greeting, from those they come face to face with
      if (d > 5.5 || v.greetIn > 0 || Math.abs(this.bearing(v, u.moverX, u.moverZ)) > 1.4 || !this.sees(v, u.moverX, u.moverZ)) return;
      v.greetIn = rand(25, 60);
      this.lookAt(v, u.moverX, u.moverZ, rand(1.2, 2.6));
      const r = Math.random();
      if (v.mode === 'cross' || v.mode === 'waitCross') return;
      if (v.look.kind === 'kid' ? r < 0.6 : r < 0.18) this.gesture(v, 'wave', 1.5);
      else if (r < 0.65) this.gesture(v, 'nod', 0.9);
      return;
    }
    if (u.moverKind !== 'car' || v.noticeIn > 0) return;
    // The player's car standing beside them
    if (this.moverStill < 2) return;
    v.noticeIn = rand(3, 8);
    if (!this.canStop(v) || !this.sees(v, u.moverX, u.moverZ)) return;
    if (v.mode === 'sit' && Math.abs(this.bearing(v, u.moverX, u.moverZ)) > 0.9) return;
    if (Math.random() < 0.6) this.lookAt(v, u.moverX, u.moverZ, rand(1.5, 4));
    if (this.actGap > 0 || d > 8.5) return;
    const likes = this.moverInTheWay && v.likes === 'none' && v.look.kind !== 'kid' ? 'angry' : v.likes;
    if (likes === 'none') {
      if (v.look.kind === 'kid' && Math.random() < 0.4) this.gesture(v, 'wave', 2, true);
      return;
    }
    if (Math.random() > (likes === 'angry' && this.moverInTheWay ? 0.8 : 0.45)) return;
    // Both hands for the camera: not under an umbrella
    if (likes === 'photo' && (v.umbrella || d < 1.6)) return;
    this.gesture(v, likes, likes === 'photo' ? rand(3.2, 5) : rand(2.4, 3.8), true);
    v.noticeIn = rand(20, 55);
    this.actGap = rand(1.2, 4.5);
  }

  /** Plays the gesture. True while it holds them where they are (the rest of their behaviour waits). */
  private perform(v: Villager, u: VillagerUpdate, dt: number): boolean {
    if (!v.act) return false;
    v.actTime += dt;
    const left = v.atCar && this.moverStill === 0; // the car drives off
    if (v.actTime > v.actLength || left || v.mode === 'dodge' || (v.act === 'photo' && v.umbrella) || u.moverKind === 'boat') {
      v.act = null;
      return false;
    }
    if (v.act !== 'cheer') this.lookAt(v, u.moverX, u.moverZ, 0.2);
    if (v.act !== 'photo' && v.act !== 'angry') return false;
    if (!this.canStop(v)) {
      v.act = null;
      return false;
    }
    // Stand and turn to it
    v.speed = Math.max(0, v.speed - dt * 5);
    if (v.mode !== 'sit') {
      v.heading = this.turnToward(v.heading, v.heading + this.bearing(v, u.moverX, u.moverZ), dt * 5);
      v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 12);
    }
    if (v.act === 'photo' && !v.shot && v.actTime > Math.min(2, v.actLength * 0.55)) {
      v.shot = true;
      const k = this.flashes[0].left > 0 ? 1 : 0;
      // The flash fires in poor light; in sunlight there is only the click
      if (this.sunY < 0.25 || u.rain > 0.3) {
        const f = this.flashes[k];
        f.left = 0.11;
        f.sprite.position.set(v.x - Math.sin(v.heading) * 0.56 * v.look.w, v.y + 1.62 * v.look.h, v.z - Math.cos(v.heading) * 0.56 * v.look.w);
        f.sprite.scale.setScalar(0.7);
      }
      this.onShutter?.(v.x, v.z);
    }
    return true;
  }

  /** Who has the floor in a conversation: it passes round every few seconds. The others watch them. */
  private talk(v: Villager, group: readonly Villager[]): void {
    const here = group.filter((m) => !m.gone);
    if (here.length < 2) return;
    const turn = Math.floor(this.clock / 4.2 + here[0].id * 0.37) % here.length;
    const speaker = here[turn];
    const facing = speaker === v ? here[(turn + 1 + (Math.floor(v.idle / 2) % Math.max(1, here.length - 1))) % here.length] : speaker;
    v.headTarget = facing === v ? 0 : THREE.MathUtils.clamp(this.bearing(v, facing.x, facing.z), -0.9, 0.9);
    v.gesture = speaker === v ? 1 : 0;
  }

  /** Walking beside the other one: on the side away from the road, behind them where it is narrow. */
  private escortStep(v: Villager, dt: number): void {
    const lead = v.buddy;
    if (!lead || lead.gone) {
      v.buddy = null;
      this.walkAlone(v, null);
      return;
    }
    const fx = -Math.sin(lead.heading);
    const fz = -Math.cos(lead.heading);
    const seg = lead.seg;
    // Outward: away from the centreline of the street they walk along
    let side = 1;
    if (seg) side = (lead.x - seg.x1) * -seg.uz + (lead.z - seg.z1) * seg.ux >= 0 ? 1 : -1;
    const nx = seg ? -seg.uz * side : -fz;
    const nz = seg ? seg.ux * side : fx;
    let tx = lead.x + nx * 0.62;
    let tz = lead.z + nz * 0.62;
    if (this.solidAt(tx, tz, 0.28) || isPointInLake(tx, tz) || getBridgeDeckHeight(lead.x, lead.z, lead.y) !== null) {
      tx = lead.x - fx * 0.85;
      tz = lead.z - fz * 0.85;
    }
    const d = Math.hypot(tx - v.x, tz - v.z);
    const keep = lead.speed > 0.1 ? lead.speed : 0;
    const want = d < 0.06 ? keep : Math.min(3.2, keep + (d > 0.25 || keep > 0 ? d * 1.6 : 0));
    v.speed += (want - v.speed) * Math.min(1, dt * 6);
    if (d > 0.05 && v.speed > 0.02) {
      const step = Math.min(d, v.speed * dt);
      this.stepBy(v, ((tx - v.x) / d) * step, ((tz - v.z) / d) * step, dt);
    }
    // Face the way they go; standing, half toward each other
    const standing = lead.speed < 0.1 && d < 0.5;
    const face = standing ? v.heading + this.bearing(v, lead.x, lead.z) * 0.6 : d > 1.2 ? Math.atan2(-(tx - v.x), -(tz - v.z)) : lead.heading;
    v.heading = this.turnToward(v.heading, face, dt * (standing ? 1.5 : 7));
    v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 14);
    this.chatWalking(v, lead);
    if (v.stuck > 4 || d > 14) {
      // Cut off from each other: each goes their own way
      v.stuck = 0;
      lead.buddy = null;
      v.buddy = null;
      this.walkAlone(v, null);
    }
  }

  /** A pair out together glance at each other as they talk. */
  private chatWalking(v: Villager, o: Villager): void {
    const turn = Math.floor(this.clock / 3.1 + v.id * 0.21 + o.id * 0.21) % 4;
    const a = turn < 2 ? v : o;
    const b = a === v ? o : v;
    a.headTarget = turn % 2 === 0 ? THREE.MathUtils.clamp(this.bearing(a, b.x, b.z), -1, 1) : 0;
    b.headTarget = 0;
  }

  /** On without the other one: in at the door they went in at, else along the street. */
  private walkAlone(v: Villager, after: Villager | null): void {
    v.stuck = 0;
    if (after?.door) {
      v.mode = 'home';
      v.door = after.door;
      v.tx = after.tx;
      v.tz = after.tz;
      return;
    }
    if (this.rejoinStreet(v)) return;
    v.mode = 'stand';
    v.timer = rand(20, 60);
  }

  /** Two people who know each other come face to face: a nod, or they stop to talk. */
  private checkMeeting(v: Villager, u: VillagerUpdate): void {
    if (v.meetIn > 0 || v.leaving || v.buddy || v.act) return;
    for (const o of this.villagers) {
      if (o === v || o.mode !== 'walk' || o.seg !== v.seg || o.dir === v.dir || o.meetIn > 0) continue;
      const d = Math.hypot(o.x - v.x, o.z - v.z);
      if (d > 2.4 || Math.abs(this.bearing(v, o.x, o.z)) > 1) continue;
      v.meetIn = rand(20, 60);
      o.meetIn = rand(20, 60);
      const r = Math.random();
      const seg = v.seg!;
      const offRoad = (p: Villager): boolean => Math.abs((p.x - seg.x1) * -seg.uz + (p.z - seg.z1) * seg.ux) > seg.halfW + 0.2;
      if (r < 0.3 && !o.leaving && !o.buddy && !o.act && u.rain < 0.2 && offRoad(v) && offRoad(o) && v.look.kind !== 'kid' && o.look.kind !== 'kid') {
        const t = rand(9, 24);
        for (const [a, b] of [[v, o], [o, v]]) {
          a.mode = 'meet';
          a.partner = b;
          a.timer = t;
        }
      } else if (r < 0.75) {
        for (const [a, b] of [[v, o], [o, v]]) {
          this.lookAt(a, b.x, b.z, 1.1);
          if (!a.act) this.gesture(a, 'nod', 0.9);
        }
      }
      return;
    }
  }

  private meetStep(v: Villager, dt: number): void {
    const o = v.partner;
    v.timer -= dt;
    if (!o || o.gone || o.partner !== v || o.mode !== 'meet' || v.timer <= 0 || v.leaving) {
      v.partner = null;
      v.mode = 'walk';
      v.gesture = 0;
      v.headTarget = 0;
      v.waitTime = 0;
      v.avoidTimer = 0;
      return;
    }
    // Up to talking distance, then stand
    const d = Math.hypot(o.x - v.x, o.z - v.z);
    v.speed = d > 1.15 ? 0.6 : 0;
    if (v.speed > 0) this.stepBy(v, ((o.x - v.x) / d) * v.speed * dt, ((o.z - v.z) / d) * v.speed * dt, dt);
    v.heading = this.turnToward(v.heading, v.heading + this.bearing(v, o.x, o.z), dt * 5);
    v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 12);
    this.talk(v, v.id < o.id ? [v, o] : [o, v]);
  }

  /** Nobody stands inside anybody else: those on the move give each other room. */
  private keepApart(dt: number): void {
    const moves = (v: Villager): boolean => (v.mode === 'walk' || v.mode === 'cross' || v.mode === 'escort' || v.mode === 'wander' || v.mode === 'return' || v.mode === 'home') && !v.gone;
    for (let i = 0; i < this.villagers.length; i++) {
      const a = this.villagers[i];
      if (a.mode === 'sit') continue;
      for (let j = i + 1; j < this.villagers.length; j++) {
        const b = this.villagers[j];
        if (b.mode === 'sit') continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.48) continue;
        const ma = moves(a);
        const mb = moves(b);
        if (!ma && !mb) continue;
        // Exactly on one spot: part along a direction of their own
        const ux = d > 0.01 ? dx / d : Math.cos(a.id);
        const uz = d > 0.01 ? dz / d : Math.sin(a.id);
        const push = Math.min(0.48 - d, 1.6 * dt) / (ma && mb ? 2 : 1);
        if (ma) this.stepBy(a, -ux * push, -uz * push, 0);
        if (mb) this.stepBy(b, ux * push, uz * push, 0);
      }
    }
  }

  /** Someone else of the chat group is still there (talking, or stepping back after a dodge). */
  private hasMate(v: Villager): boolean {
    if (!v.mates || !v.spot) return false;
    for (const m of v.mates) if (m !== v && !m.gone && m.spot !== null && m.spot.group === v.spot.group) return true;
    return false;
  }

  /**
   * Someone going home off the street: a house on their side of the street, close by, that they
   * can walk straight up to without a solid (a fence, a post, another house) in between. They go
   * in at its wall (null: none in reach).
   */
  private findDoor(v: Villager): { box: ColliderBox; x: number; z: number } | null {
    const seg = v.seg;
    let best: { box: ColliderBox; x: number; z: number } | null = null;
    let bestD = 28;
    const seen = new Set<ColliderBox>();
    for (let cx = -3; cx <= 3; cx++) {
      for (let cz = -3; cz <= 3; cz++) {
        const list = this.boxGrid.get(this.boxKey(v.x + cx * BOX_CELL, v.z + cz * BOX_CELL));
        if (!list) continue;
        for (const b of list) {
          if (seen.has(b)) continue;
          seen.add(b);
          // Buildings only (the boxes with a roof height), not a garden shed's worth of box
          if (b.topY === undefined || (b.maxX - b.minX) * (b.maxZ - b.minZ) < 12) continue;
          const px = THREE.MathUtils.clamp(v.x, b.minX, b.maxX);
          const pz = THREE.MathUtils.clamp(v.z, b.minZ, b.maxZ);
          const d = Math.hypot(px - v.x, pz - v.z);
          if (d < 0.5 || d > bestD) continue;
          // Stop just short of the wall
          const tx = px + ((v.x - px) / d) * (BODY_R + 0.12);
          const tz = pz + ((v.z - pz) / d) * (BODY_R + 0.12);
          if (seg) {
            // On their own side of the street, never across the carriageway
            const cs = THREE.MathUtils.clamp((tx - seg.x1) * seg.ux + (tz - seg.z1) * seg.uz, 0, seg.len);
            const lat = (tx - seg.x1 - seg.ux * cs) * -seg.uz + (tz - seg.z1 - seg.uz * cs) * seg.ux;
            const myLat = (v.x - seg.x1 - seg.ux * cs) * -seg.uz + (v.z - seg.z1 - seg.uz * cs) * seg.ux;
            if (Math.sign(lat) !== Math.sign(myLat) || Math.abs(lat) < seg.halfW + 0.4) continue;
          }
          if (isPointInLake(tx, tz) || onRailway(tx, tz) || !this.pathClear(v.x, v.z, tx, tz)) continue;
          bestD = d;
          best = { box: b, x: tx, z: tz };
        }
      }
    }
    return best;
  }

  /** Back onto the walk line of the nearest street, walking on (false: no street in reach or the way there is blocked). */
  private rejoinStreet(v: Villager): boolean {
    const near = this.net.nearest(v.x, v.z, 45);
    if (!near) return false;
    const seg = near.seg;
    const lat = (v.x - seg.x1 - seg.ux * near.s) * -seg.uz + (v.z - seg.z1 - seg.uz * near.s) * seg.ux;
    const latSide: 1 | -1 = lat >= 0 ? 1 : -1;
    // Stay on the side of the street they are already on (never cut across the asphalt to rejoin)
    const side: 1 | -1 = latSide;
    const dir: 1 | -1 = pavOn(seg, side) ? (Math.random() < 0.5 ? 1 : -1) : (-side as 1 | -1);
    // The way onto the walking line (a little ahead, where they will join it) must be open
    const probe = { ...v, latSeg: null } as Villager;
    probe.side = side;
    let ok = false;
    for (const ahead of [1.3, 3, -1.3, -3]) {
      const s = THREE.MathUtils.clamp(near.s + ahead, 0, seg.len);
      const [tx, tz] = this.segPoint(seg, s, this.baseLat(probe, seg, s));
      if (this.pathClear(v.x, v.z, tx, tz)) {
        ok = true;
        v.dir = ahead > 0 ? dir : (-dir as 1 | -1);
        break;
      }
    }
    if (!ok) return false;
    v.seg = seg;
    v.s = near.s;
    v.side = side;
    v.latSeg = null;
    v.detour = THREE.MathUtils.clamp(lat - this.baseLat(v, seg, near.s), -2.6, 2.6);
    v.detourTarget = 0;
    v.mode = 'walk';
    v.stuck = 0;
    v.crossCooldown = rand(4, 12);
    v.jaywalkCooldown = rand(45, 120);
    return true;
  }

  /** Walking straight to a front door (going in when there), off the pier to its landward end, or out of a bus shelter. */
  private homeStep(v: Villager, dt: number): void {
    const d = Math.hypot(v.tx - v.x, v.tz - v.z);
    if (d < 0.12) {
      if (v.door) {
        v.gone = true; // removed (as 'door') by the update loop
        return;
      }
      // Off the pier / out of the shelter: on along the street
      if (!this.rejoinStreet(v)) {
        v.mode = 'stand';
        v.timer = rand(20, 60);
      }
      return;
    }
    v.speed += (v.look.pace - v.speed) * Math.min(1, dt * 4);
    this.moveToward(v, v.tx, v.tz, v.speed, dt, false);
    if (v.stuck > 1.2) {
      // Something got in the way (a parked car, someone else): back to the street
      v.door = null;
      v.doorWait = rand(3, 6);
      v.stuck = 0;
      if (!this.rejoinStreet(v)) {
        v.mode = 'stand';
        v.timer = rand(10, 30);
      }
    }
  }

  private turnToward(h: number, target: number, k: number): number {
    let d = target - h;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return h + d * Math.min(1, k);
  }

  private segPoint(seg: WalkSeg, s: number, lat: number): [number, number] {
    const cs = THREE.MathUtils.clamp(s, 0, seg.len);
    return [seg.x1 + seg.ux * cs - seg.uz * lat, seg.z1 + seg.uz * cs + seg.ux * lat];
  }

  /** Lateral offset of the walking line on `seg` at `s` (on a bridge deck: just inside its kerb). */
  private baseLat(v: Villager, seg: WalkSeg, s: number): number {
    const cs = THREE.MathUtils.clamp(s, 0, seg.len);
    const ox = seg.x1 + seg.ux * cs;
    const oz = seg.z1 + seg.uz * cs;
    // On the deck only on the bridge's own road (a street under a viaduct keeps its pavement line)
    const onDeck = getBridgeDeckAlong(ox, oz, seg.ux, seg.uz) !== null;
    if (onDeck) return v.side * Math.max(0.5, seg.halfW - 0.35);
    if (!pavOn(seg, v.side)) return v.side * offOn(seg, v.side);
    // The kostka follows the drawn road edge, which strays a little from the data centreline:
    // find the offset that is actually on the pavement (looked up again every 0.75 m)
    if (v.latSeg !== seg || v.latSide !== v.side || Math.abs(cs - v.latS) > 0.75) {
      v.latSeg = seg;
      v.latSide = v.side;
      v.latS = cs;
      v.latOff = seg.off;
      for (const d of [0, -0.35, 0.35, -0.7, 0.7, -1.05]) {
        const off = seg.off + d;
        if (isOnPavement(ox - seg.uz * off * v.side, oz + seg.ux * off * v.side)) {
          v.latOff = off;
          break;
        }
      }
    }
    return v.side * v.latOff;
  }

  private walk(v: Villager, u: VillagerUpdate, dt: number): void {
    const seg = v.seg;
    if (!seg) {
      v.mode = 'stand';
      return;
    }
    const base = this.baseLat(v, seg, v.s);

    // Look ahead for anything in the way every 0.2 s and pick a line round it
    v.avoidTimer -= dt;
    if (v.avoidTimer <= 0) {
      v.avoidTimer = 0.2;
      this.planDetour(v, seg, base, u);
      this.checkMeeting(v, u);
      if ((v.mode as Mode) === 'meet') return;
    }
    // Out together: wait for the other one when they stop for something or fall behind
    const b = v.buddy;
    const waits = b !== null && !b.gone && ((b.act === 'photo' || b.act === 'angry') || Math.hypot(b.x - v.x, b.z - v.z) > 2.6);
    // Barriers down at the level crossing: wait at them (anyone already between walks on out)
    let atGate = false;
    for (const g of u.gates) {
      const d = Math.hypot(v.x - g.x, v.z - g.z);
      if (d <= g.half + 0.3 || d > g.half + 2.5) continue;
      const [nx, nz] = this.segPoint(seg, v.s + v.dir * 0.8, base + v.detour);
      if (Math.hypot(nx - g.x, nz - g.z) < d) atGate = true;
    }
    const hurry = u.rain > 0.2 && !v.umbrella ? 1.55 : 1;
    const want = v.blocked || atGate || waits ? 0 : v.look.pace * hurry;
    v.speed += (want - v.speed) * Math.min(1, dt * 4);
    if (v.blocked && !atGate) {
      v.waitTime += dt;
      if (v.waitTime > 3.5) {
        // Nobody is moving out of the way: go back the way they came
        v.dir = -v.dir as 1 | -1;
        v.waitTime = 0;
        v.blocked = false;
      }
    } else v.waitTime = 0;
    v.detour += THREE.MathUtils.clamp(v.detourTarget - v.detour, -1.3 * dt, 1.3 * dt);

    // Going home: in at the first front door on their side of the street they can walk up to
    if (v.leaving) {
      v.doorWait -= dt;
      if (v.doorWait <= 0 && !v.blocked && !atGate) {
        v.doorWait = 1;
        const door = this.findDoor(v);
        if (door) {
          v.mode = 'home';
          v.door = door.box;
          v.tx = door.x;
          v.tz = door.z;
          v.stuck = 0;
          return;
        }
      }
    }
    // Walked into something the look-ahead did not see (a solid streamed in, a corner): turn round
    if (v.stuck > 1.2) {
      v.stuck = 0;
      v.dir = -v.dir as 1 | -1;
      v.detourTarget = 0;
    }

    v.s += v.dir * v.speed * dt;
    if (v.s < 0 || v.s > seg.len) this.nextSegment(v);
    const cur = v.seg!;
    const lat = this.baseLat(v, cur, v.s) + v.detour;
    const [cx, cz] = this.segPoint(cur, v.s + v.dir * 1.3, lat);
    if (isPointInLake(cx, cz)) {
      // The path runs into the water: turn round
      v.dir = -v.dir as 1 | -1;
      return;
    }
    const sBefore = v.s - v.dir * v.speed * dt;
    const x0 = v.x;
    const z0 = v.z;
    this.moveToward(v, cx, cz, v.speed, dt, Math.abs(lat) < cur.halfW);
    // Held back by a solid: the walking line waits for them (it never runs on ahead of the body)
    if (cur === seg && v.speed > 0.05 && Math.hypot(v.x - x0, v.z - z0) < v.speed * dt * 0.3) v.s = THREE.MathUtils.clamp(sBefore, 0, seg.len);

    // Crossing: mostly at zebra crossings; rarely away from one, and only on quiet unpaved side
    // lanes with no zebra crossing nearby
    v.crossCooldown -= dt;
    v.jaywalkCooldown -= dt;
    if (!v.blocked && !atGate && !v.leaving) {
      if (v.crossCooldown <= 0) {
        const zebra = this.zebraAt(v.x, v.z, cur);
        if (zebra) {
          if (Math.random() < 0.55) {
            const cs = THREE.MathUtils.clamp((zebra.x - cur.x1) * cur.ux + (zebra.z - cur.z1) * cur.uz, 0, cur.len);
            const from = this.baseLat(v, cur, cs);
            const [ax, az] = this.segPoint(cur, cs, -from);
            if (!isPointInLake(ax, az) && this.pathClear(v.x, v.z, ax, az)) {
              v.s = cs;
              v.mode = 'waitCross';
              v.crossFrom = from;
              v.crossTo = -from;
              v.waitTime = 0;
            } else {
              v.crossCooldown = 5;
            }
          } else {
            v.crossCooldown = 5;
          }
        } else {
          v.crossCooldown = 0.25;
        }
      }
      if (v.mode === 'walk' && v.jaywalkCooldown <= 0 && v.crossCooldown <= 0.25) {
        v.jaywalkCooldown = rand(35, 90);
        if (
          !cur.main &&
          !(cur.pavP && cur.pavN) &&
          getBridgeDeckHeight(v.x, v.z, v.y) === null &&
          !this.zebraNear(v.x, v.z, 80) &&
          Math.random() < 0.15
        ) {
          const from = this.baseLat(v, cur, v.s);
          const [ax, az] = this.segPoint(cur, v.s, -from);
          if (!isPointInLake(ax, az) && this.pathClear(v.x, v.z, ax, az)) {
            v.mode = 'waitCross';
            v.crossFrom = from;
            v.crossTo = -from;
            v.waitTime = 0;
          }
        }
      }
    }
  }

  /** A painted zebra crossing aligned with `seg` right at (x, z), if any. */
  private zebraAt(x: number, z: number, seg: WalkSeg): (typeof PEDESTRIAN_CROSSINGS)[number] | null {
    for (const c of PEDESTRIAN_CROSSINGS) {
      if (Math.abs(c.ux * seg.ux + c.uz * seg.uz) <= 0.8) continue;
      const dx = x - c.x;
      const dz = z - c.z;
      if (Math.abs(dx) > c.roadWidth + 4 || Math.abs(dz) > c.roadWidth + 4) continue;
      if (Math.abs(dx * c.ux + dz * c.uz) < 1.5 && Math.abs(dx * c.uz - dz * c.ux) < c.roadWidth / 2 + 3.5) return c;
    }
    return null;
  }

  /** Is there a painted zebra crossing within `r` m of (x, z)? */
  private zebraNear(x: number, z: number, r: number): boolean {
    const r2 = r * r;
    for (const c of PEDESTRIAN_CROSSINGS) {
      const dx = c.x - x;
      const dz = c.z - z;
      if (Math.abs(dx) < r && Math.abs(dz) < r && dx * dx + dz * dz < r2) return true;
    }
    return false;
  }

  private nextSegment(v: Villager): void {
    const seg = v.seg!;
    const atEnd: 0 | 1 = v.s > seg.len ? 1 : 0;
    const over = atEnd ? v.s - seg.len : -v.s;
    const key = atEnd ? seg.k2 : seg.k1;
    const options = (this.net.ends.get(key) ?? []).filter((o) => o.seg !== seg);
    if (options.length === 0) {
      // Dead end: turn round
      v.dir = -v.dir as 1 | -1;
      v.s = atEnd ? seg.len - over : over;
      return;
    }
    // Mostly carry straight on
    const tx = seg.ux * v.dir;
    const tz = seg.uz * v.dir;
    let best = options[0];
    let bestScore = -Infinity;
    for (const o of options) {
      const ox = o.end === 0 ? o.seg.ux : -o.seg.ux;
      const oz = o.end === 0 ? o.seg.uz : -o.seg.uz;
      const score = ox * tx + oz * tz + Math.random() * 1.2;
      if (score > bestScore) {
        bestScore = score;
        best = o;
      }
    }
    const rel = v.side * v.dir; // side relative to the direction of travel
    v.seg = best.seg;
    v.dir = best.end === 0 ? 1 : -1;
    v.s = best.end === 0 ? Math.min(over, best.seg.len) : Math.max(0, best.seg.len - over);
    v.side = (rel * v.dir) as 1 | -1;
    v.detour = 0;
    v.detourTarget = 0;
  }

  private moveToward(v: Villager, tx: number, tz: number, speed: number, dt: number, onRoad: boolean): void {
    const dx = tx - v.x;
    const dz = tz - v.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-4) {
      // Catch up a little when the line jumps (a corner, a detour)
      const step = Math.min(d, speed * dt * (d > 1.8 ? 1.25 : 1));
      this.stepBy(v, (dx / d) * step, (dz / d) * step, dt);
      if (speed > 0.05) v.heading = this.turnToward(v.heading, Math.atan2(-dx, -dz), dt * 7);
    }
    v.y += (this.ground(v.x, v.z, onRoad, v.y) - v.y) * Math.min(1, dt * 14);
  }

  /**
   * Chooses the lateral line on the street for the next few metres: the usual one when it is
   * clear, else the nearest gap round whatever is in the way (a parked car, an NPC car on the
   * verge, a post, someone coming the other way), stepping onto the road edge if it has to.
   * No gap: stop and wait.
   */
  private planDetour(v: Villager, seg: WalkSeg, base: number, u: VillagerUpdate): void {
    const fx = seg.ux * v.dir;
    const fz = seg.uz * v.dir;
    const nx = -seg.uz;
    const nz = seg.ux;
    const cs = THREE.MathUtils.clamp(v.s, 0, seg.len);
    const ox = seg.x1 + seg.ux * cs;
    const oz = seg.z1 + seg.uz * cs;
    const body = 0.32;
    const intervals: Array<[number, number]> = [];
    let oncoming = false;
    const addCircle = (x: number, z: number, r: number): void => {
      const a = (x - v.x) * fx + (z - v.z) * fz;
      if (a < -0.4 - r || a > 4.5 + r) return;
      const l = (x - ox) * nx + (z - oz) * nz;
      intervals.push([l - r - body, l + r + body]);
    };
    for (const c of u.circles) addCircle(c.x, c.z, c.r);
    for (const o of this.villagers) {
      if (o === v || o === v.buddy || Math.abs(o.x - v.x) > 6 || Math.abs(o.z - v.z) > 6) continue;
      // Someone walking the same way at the same pace is not in the way
      if (o.mode === 'walk' && o.seg === seg && o.dir === v.dir && (o.x - v.x) * fx + (o.z - v.z) * fz > 1.2) continue;
      addCircle(o.x, o.z, 0.22);
      if (o.speed > 0.2 && -Math.sin(o.heading) * fx - Math.cos(o.heading) * fz < -0.5) oncoming = true;
    }
    for (const car of u.cars) {
      if (Math.abs(car.x - v.x) > 9 || Math.abs(car.z - v.z) > 9) continue;
      const cfx = -Math.sin(car.heading);
      const cfz = -Math.cos(car.heading);
      for (const k of [-0.62, 0, 0.62]) addCircle(car.x + cfx * car.halfLength * k, car.z + cfz * car.halfLength * k, car.halfWidth + 0.1);
    }
    // Solid boxes: project the corners onto the street frame (every cell the look-ahead reaches)
    const keys = new Set<number>();
    for (const a of [0, 2.3, 4.6]) keys.add(this.boxKey(v.x + fx * a, v.z + fz * a));
    const seen = this.detourSeen;
    seen.clear();
    for (const key of keys) {
      const list = this.boxGrid.get(key);
      if (!list) continue;
      for (const b of list) {
        if (seen.has(b)) continue;
        seen.add(b);
        let aMin = Infinity;
        let aMax = -Infinity;
        let lMin = Infinity;
        let lMax = -Infinity;
        for (const [bx, bz] of [[b.minX, b.minZ], [b.maxX, b.minZ], [b.minX, b.maxZ], [b.maxX, b.maxZ]]) {
          const a = (bx - v.x) * fx + (bz - v.z) * fz;
          const l = (bx - ox) * nx + (bz - oz) * nz;
          aMin = Math.min(aMin, a);
          aMax = Math.max(aMax, a);
          lMin = Math.min(lMin, l);
          lMax = Math.max(lMax, l);
        }
        if (aMax < -0.4 || aMin > 4.5) continue;
        intervals.push([lMin - body, lMax + body]);
      }
    }
    // Guardrails: the stretch of rail within the look-ahead, as an interval across the street
    for (const key of keys) {
      const rails = this.railGrid.get(key);
      if (!rails) continue;
      for (const r of rails) {
        let aMin = Infinity;
        let aMax = -Infinity;
        let lMin = Infinity;
        let lMax = -Infinity;
        for (let t = 0; t <= 1.0001; t += 0.125) {
          const px = r.ax + (r.bx - r.ax) * t;
          const pz = r.az + (r.bz - r.az) * t;
          const a = (px - v.x) * fx + (pz - v.z) * fz;
          if (a < -0.4 || a > 4.5) continue;
          const l = (px - ox) * nx + (pz - oz) * nz;
          aMin = Math.min(aMin, a);
          aMax = Math.max(aMax, a);
          lMin = Math.min(lMin, l);
          lMax = Math.max(lMax, l);
        }
        if (aMax < aMin) continue;
        intervals.push([lMin - body - r.halfThick, lMax + body + r.halfThick]);
      }
    }
    const free = (l: number): boolean => {
      for (const [a, b] of intervals) if (l > a && l < b) return false;
      return true;
    };
    if (free(base)) {
      v.detourTarget = 0;
      v.blocked = false;
      return;
    }
    // Candidate lines: just outside each blocked interval, nearest to the usual one first
    const cands: number[] = [];
    for (const [a, b] of intervals) cands.push(a - 0.05, b + 0.05);
    // Someone coming the other way: both keep to their right, so neither mirrors the other
    const cost = (l: number): number => Math.abs(l - base) + (oncoming && (l - base) * v.dir < 0 ? 0.7 : 0);
    cands.sort((p, q) => cost(p) - cost(q));
    const sign = Math.sign(base) || 1;
    for (const l of cands) {
      if (Math.abs(l - base) > 2.6 || !free(l)) continue;
      // At most a metre out into the carriageway
      if (l * sign < seg.halfW - 1.0) continue;
      const [px, pz] = this.segPoint(seg, v.s + v.dir * 2, l);
      if (isPointInLake(px, pz)) continue;
      v.detourTarget = l - base;
      v.blocked = false;
      return;
    }
    v.blocked = true;
  }

  /**
   * The vehicle (NPC car or the player's) that matters most to someone crossing here: seconds
   * until it reaches the line they cross on (0: standing on it; Infinity: none coming), and
   * where on that line it will pass (offset from the centreline). One that stands short of the
   * line, or is slowing to a stop before it, lets them go.
   */
  private nextVehicle(v: Villager, u: VillagerUpdate, latFrom = -Infinity, latTo = Infinity): { time: number; lat: number; half: number; speed: number } {
    const seg = v.seg!;
    const out = { time: Infinity, lat: 0, half: 1, speed: 0 };
    const vLat = (v.x - seg.x1) * -seg.uz + (v.z - seg.z1) * seg.ux;
    const check = (x: number, z: number, fx: number, fz: number, speed: number, halfLen: number, halfWidth: number): void => {
      const dx = v.x - x;
      const dz = v.z - z;
      if (dx * dx + dz * dz > 70 * 70) return;
      const dir = fx * seg.ux + fz * seg.uz;
      // Distance along the street to the line they cross on
      const s = dx * seg.ux + dz * seg.uz;
      const along = dir >= 0 ? s : -s;
      const lat = vLat - (dx * -seg.uz + dz * seg.ux);
      if (Math.abs(lat) > seg.halfW + 5) return; // not on this street
      const reach = halfLen * Math.max(0.5, Math.abs(dir)) + 0.6;
      if (along < -reach) return; // gone past
      const at = lat + (Math.abs(dir) > 0.3 ? ((fx * -seg.uz + fz * seg.ux) / Math.abs(dir)) * Math.max(0, along) : 0);
      if (at < latFrom - halfWidth || at > latTo + halfWidth) return;
      let time: number;
      if (along <= reach) time = 0;
      else if (speed < 0.5 || Math.abs(dir) < 0.3) return;
      else time = (along - reach) / speed;
      if (time < out.time) {
        out.time = time;
        out.lat = at;
        out.half = halfWidth;
        out.speed = speed;
      }
    };
    for (const c of u.cars) check(c.x, c.z, -Math.sin(c.heading), -Math.cos(c.heading), c.currentSpeed, c.halfLength, c.halfWidth);
    if (u.moverKind !== 'foot' && u.moverKind !== 'boat') {
      const sp = Math.hypot(u.moverVX, u.moverVZ);
      // Standing: its heading does not matter much, its place does
      check(u.moverX, u.moverZ, sp > 0.3 ? u.moverVX / sp : seg.ux, sp > 0.3 ? u.moverVZ / sp : seg.uz, sp, u.moverKind === 'car' ? 2.2 : 0.9, u.moverHalfWidth);
    }
    return out;
  }

  /** Is there time to walk across (a gap in the traffic, or everyone has stopped for them)? */
  private roadClear(v: Villager, u: VillagerUpdate): boolean {
    const t = this.nextVehicle(v, u).time;
    return t > (v.seg!.halfW * 2 + 1.5) / Math.max(v.look.pace * 1.2, 1.35) + 0.8;
  }

  private waitToCross(v: Villager, u: VillagerUpdate, dt: number): void {
    const seg = v.seg!;
    v.speed = 0;
    // Stand at the kerb facing across, looking both ways
    // Across = towards -sign(crossFrom) × the street's right normal (-uz, ux)
    const sg = Math.sign(v.crossFrom) || 1;
    const across = Math.atan2(-sg * seg.uz, sg * seg.ux);
    v.heading = this.turnToward(v.heading, across, dt * 5);
    v.headTarget = Math.sin(v.idle * 1.3) * 0.75;
    v.waitTime += dt;
    if (this.roadClear(v, u)) {
      v.mode = 'cross';
      v.headTarget = 0;
      v.waitTime = 0;
      // The player has stopped to let them over: a hand raised in thanks
      const d = Math.hypot(u.moverX - v.x, u.moverZ - v.z);
      if (u.moverKind !== 'foot' && u.moverKind !== 'boat' && d < 12 && this.moverStill > 0 && this.moverStill < 15 && Math.random() < 0.8) this.gesture(v, 'thanks', 1.8);
      return;
    }
    if (v.waitTime > 12) {
      v.mode = 'walk';
      v.headTarget = 0;
      v.crossCooldown = rand(20, 50);
      v.jaywalkCooldown = rand(60, 140);
    }
  }

  private crossStep(v: Villager, u: VillagerUpdate, dt: number): void {
    const seg = v.seg!;
    const cs = THREE.MathUtils.clamp(v.s, 0, seg.len);
    const ox = seg.x1 + seg.ux * cs;
    const oz = seg.z1 + seg.uz * cs;
    const lat = (v.x - ox) * -seg.uz + (v.z - oz) * seg.ux;
    let speed = Math.max(v.look.pace * 1.2, 1.35);
    // Someone comes after all: stop short of their lane, or run if already in it
    const sgn = Math.sign(v.crossTo - lat) || 1;
    const c = this.nextVehicle(v, u, sgn > 0 ? lat - 0.3 : -Infinity, sgn > 0 ? Infinity : lat + 0.3);
    if (c.time < 2.2 && (c.speed > 2 || c.time === 0)) {
      const ahead = (c.lat - lat) * sgn - c.half;
      if (ahead > 0.35 && ahead < speed * (c.time + 0.6) + 0.5) speed = 0;
      else if (ahead <= 0.35 && c.time > 0) speed = 3.4;
    }
    v.waitTime = speed === 0 ? v.waitTime + dt : 0;
    if (v.waitTime > 8 && Math.abs(lat) > seg.halfW - 0.6) {
      // Nobody lets them over: back to the kerb they came from
      v.mode = 'walk';
      v.crossCooldown = rand(20, 50);
      v.jaywalkCooldown = rand(60, 140);
      return;
    }
    v.speed += (speed - v.speed) * Math.min(1, dt * 8);
    speed = v.speed;
    if (v.stuck > 1.2) {
      // Something solid in the way across: back to their own side
      v.stuck = 0;
      v.mode = 'walk';
      v.crossCooldown = rand(20, 50);
      v.jaywalkCooldown = rand(60, 140);
      return;
    }
    const remaining = v.crossTo - lat;
    if (Math.abs(remaining) < 0.15) {
      // Over: now on the other side; with no pavement, keep left of the new direction
      v.side = -v.side as 1 | -1;
      // With no pavement on this side, walk on facing the traffic (the left of the new direction)
      if (!pavOn(seg, v.side)) v.dir = -v.side as 1 | -1;
      else if (Math.random() < 0.4) v.dir = -v.dir as 1 | -1;
      v.detour = 0;
      v.detourTarget = 0;
      v.mode = 'walk';
      v.crossCooldown = rand(30, 90);
      v.jaywalkCooldown = rand(60, 160);
      return;
    }
    const [tx, tz] = this.segPoint(seg, v.s, v.crossTo);
    this.moveToward(v, tx, tz, speed, dt, Math.abs(lat) < seg.halfW);
  }

  /**
   * The player's car or bike heading for someone: they jump out of its way, sideways off its
   * line (never into the water, never off the pier), with a start. Anyone it passes close to
   * flinches.
   */
  private checkDodge(v: Villager, u: VillagerUpdate): void {
    if (u.moverKind === 'boat') return;
    const sp = Math.hypot(u.moverVX, u.moverVZ);
    // A runner is stepped aside for; someone walking is walked round
    if (sp < (u.moverKind === 'foot' ? 2.6 : 2)) return;
    const px = v.x - u.moverX;
    const pz = v.z - u.moverZ;
    const dist = Math.hypot(px, pz);
    const maxDist = u.moverKind === 'foot' ? 5 : Math.min(sp * 0.75 + 2.5, 13);
    if (dist > maxDist) return;
    const t = (px * u.moverVX + pz * u.moverVZ) / (sp * sp);
    if (t < 0 || t > 0.75) return;
    const cx = px - u.moverVX * t;
    const cz = pz - u.moverVZ * t;
    const miss = Math.hypot(cx, cz);
    const reach = u.moverKind === 'foot' ? 0.55 : u.moverHalfWidth + 0.4;
    if (miss > reach + 0.45) return;
    if (u.moverKind !== 'foot' && dist < Math.min(sp * 0.55 + 2, 10)) v.startle = 1;
    if (miss > reach) return;
    // Away from the vehicle's line, the shorter way first
    const vx = u.moverVX / sp;
    const vz = u.moverVZ / sp;
    let nx = -vz;
    let nz = vx;
    if (nx * px + nz * pz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const onPier = isOnHalnyPier(v.x, v.z);
    const ok = (x: number, z: number): boolean => (onPier ? isOnHalnyPier(x, z) && Math.abs(z - HALNY_PIER.z) < HALNY_PIER.halfWidth - 0.3 : !isPointInLake(x, z));
    const jump = reach - miss + 0.55;
    let tx = v.x + nx * jump;
    let tz = v.z + nz * jump;
    if (!ok(tx, tz)) {
      const other = reach + miss + 0.7;
      tx = v.x - nx * other;
      tz = v.z - nz * other;
      if (!ok(tx, tz)) return; // nowhere to go: they stand and flinch
    }
    if (v.mode !== 'return') v.resume = v.mode === 'waitCross' || v.mode === 'cross' || v.mode === 'meet' ? 'walk' : v.mode;
    v.mode = 'dodge';
    v.tx = tx;
    v.tz = tz;
    v.timer = 0.9;
    v.act = null;
    v.startle = u.moverKind === 'foot' ? 0.25 : 1;
    v.furious = u.moverKind !== 'foot' && v.look.kind !== 'kid' && Math.random() < (v.likes === 'angry' ? 0.95 : 0.55);
  }

  private dodgeStep(v: Villager, dt: number): void {
    v.timer -= dt;
    v.speed = 4.2;
    const dx = v.tx - v.x;
    const dz = v.tz - v.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.05) {
      const step = Math.min(d, v.speed * dt);
      this.stepBy(v, (dx / d) * step, (dz / d) * step, dt);
    }
    v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 14);
    if (v.timer > 0 && d > 0.05) return;
    v.stuck = 0;
    v.speed = 0;
    if (v.furious) {
      v.furious = false;
      this.gesture(v, 'angry', rand(2, 3.4));
    }
    if (v.resume === 'walk' && v.seg) {
      // Back to the street from wherever the jump landed
      const seg = v.seg;
      const s = THREE.MathUtils.clamp((v.x - seg.x1) * seg.ux + (v.z - seg.z1) * seg.uz, 0, seg.len);
      const lat = (v.x - seg.x1 - seg.ux * s) * -seg.uz + (v.z - seg.z1 - seg.uz * s) * seg.ux;
      v.s = s;
      v.detour = THREE.MathUtils.clamp(lat - this.baseLat(v, seg, s), -2.6, 2.6);
      v.detourTarget = 0;
      v.mode = 'walk';
    } else if (v.spot) {
      v.mode = 'return';
    } else v.mode = v.resume;
  }

  private returnStep(v: Villager, dt: number): void {
    const s = v.spot!;
    const d = Math.hypot(s.x - v.x, s.z - v.z);
    if (d < 0.1) {
      v.x = s.x;
      v.z = s.z;
      v.mode = s.kind === 'wander' ? 'wander' : s.kind;
      v.timer = rand(2, 5);
      return;
    }
    v.speed = 1.2;
    this.moveToward(v, s.x, s.z, v.speed, dt, false);
    if (v.stuck > 1.2) {
      // The way back is blocked: they give the spot up
      v.stuck = 0;
      this.leaveSpot(v);
    }
  }

  private wanderStep(v: Villager, dt: number): void {
    const area = v.spot?.area;
    const fp = FOOTBALL_PITCH;
    const d = Math.hypot(v.tx - v.x, v.tz - v.z);
    if (d < 0.3) {
      v.speed = 0;
      v.timer -= dt;
      v.y += (this.ground(v.x, v.z, false, v.y) - v.y) * Math.min(1, dt * 12);
      if (v.timer <= 0 && area && v.spot?.world) {
        // A stroll along the beach, never into the water
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * area.halfL;
        const tx = v.spot.x + Math.cos(a) * r;
        const tz = v.spot.z + Math.sin(a) * r;
        if (!isPointInLake(tx, tz) && this.clearOfSolids(tx, tz, 0.3)) {
          v.tx = tx;
          v.tz = tz;
        }
        v.timer = rand(3, 9);
      } else if (v.timer <= 0 && area) {
        [v.tx, v.tz] = fp.toWorld(rand(-area.halfL, area.halfL), rand(-area.halfW, area.halfW));
        v.timer = rand(0.8, 3);
        v.look.pace = rand(1.6, 3.4); // a jog or a sprint after the ball
      }
      return;
    }
    v.speed += (v.look.pace - v.speed) * Math.min(1, dt * 3);
    this.moveToward(v, v.tx, v.tz, v.speed, dt, false);
    if (v.stuck > 0.8) {
      // Ran up against something: stop there and pick somewhere else
      v.stuck = 0;
      v.tx = v.x;
      v.tz = v.z;
    }
  }

  /**
   * Leaves a spot: off the pier along its deck first; going home, in at a front door close by;
   * otherwise onto the nearest street and away. Where no way out is open (no street in reach, a
   * fence in between) they stay a while longer.
   */
  private leaveSpot(v: Villager): void {
    const release = (): void => {
      if (v.spot) v.spot.taken = null;
      v.spot = null;
      v.mates = null;
    };
    if (isOnHalnyPier(v.x, v.z)) {
      // Along the deck to its landward end, then on along the street
      const p = HALNY_PIER;
      release();
      v.mode = 'home';
      v.door = null;
      v.tx = p.xStart + 0.6;
      v.tz = THREE.MathUtils.clamp(v.z, p.z - p.halfWidth + 0.7, p.z + p.halfWidth - 0.7);
      v.stuck = 0;
      return;
    }
    if (v.leaving) {
      const door = this.findDoor(v);
      if (door) {
        release();
        v.mode = 'home';
        v.door = door.box;
        v.tx = door.x;
        v.tz = door.z;
        v.stuck = 0;
        return;
      }
    }
    if (v.mode === 'sit') {
      // Up from the seat and out the way they face (a bus shelter is open at the front, its
      // walls are the collider round the bench), then on to the street
      release();
      v.mode = 'home';
      v.door = null;
      v.tx = v.x - Math.sin(v.heading) * 1.3;
      v.tz = v.z - Math.cos(v.heading) * 1.3;
      v.stuck = 0;
      return;
    }
    const was = v.mode;
    if (!this.rejoinStreet(v)) {
      v.mode = was;
      v.timer = rand(20, 60);
      return;
    }
    release();
  }

  // ------------------------------------------------------------ outputs

  private boxKey(x: number, z: number): number {
    return (Math.floor(x / BOX_CELL) + 4096) * 8192 + (Math.floor(z / BOX_CELL) + 4096);
  }

  private binBoxes(boxes: readonly ColliderBox[], mx: number, mz: number): void {
    this.boxGrid.clear();
    this.houseGrid.clear();
    let houses = 0;
    for (const b of boxes) {
      // Buildings (the only boxes with a roof height): how built-up it is here
      if (b.topY !== undefined && (b.maxX - b.minX) * (b.maxZ - b.minZ) > 25) {
        const hx = (b.minX + b.maxX) / 2;
        const hz = (b.minZ + b.maxZ) / 2;
        const k = (Math.floor(hx / HOUSE_CELL) + 4096) * 8192 + (Math.floor(hz / HOUSE_CELL) + 4096);
        this.houseGrid.set(k, (this.houseGrid.get(k) ?? 0) + 1);
        if (Math.hypot(hx - mx, hz - mz) < HOUSE_R) houses++;
      }
      // Huge boxes (whole terrain features) are not street furniture
      if (b.maxX - b.minX > 80 || b.maxZ - b.minZ > 80) continue;
      const c0x = Math.floor((b.minX - 1) / BOX_CELL);
      const c1x = Math.floor((b.maxX + 1) / BOX_CELL);
      const c0z = Math.floor((b.minZ - 1) / BOX_CELL);
      const c1z = Math.floor((b.maxZ + 1) / BOX_CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cz = c0z; cz <= c1z; cz++) {
          const key = (cx + 4096) * 8192 + (cz + 4096);
          const list = this.boxGrid.get(key);
          if (list) list.push(b);
          else this.boxGrid.set(key, [b]);
        }
      }
    }
    this.housesNearMover = houses;
    // Guardrails (bridges, the dam, the street furniture's): solid for villagers as for every mover
    this.railGrid.clear();
    const reach = CROWD.despawn + 20;
    for (const r of BRIDGE_BARRIERS) {
      if (r.maxX < mx - reach || r.minX > mx + reach || r.maxZ < mz - reach || r.minZ > mz + reach) continue;
      const pad = r.halfThick + 1;
      const c0x = Math.floor((Math.min(r.ax, r.bx) - pad) / BOX_CELL);
      const c1x = Math.floor((Math.max(r.ax, r.bx) + pad) / BOX_CELL);
      const c0z = Math.floor((Math.min(r.az, r.bz) - pad) / BOX_CELL);
      const c1z = Math.floor((Math.max(r.az, r.bz) + pad) / BOX_CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cz = c0z; cz <= c1z; cz++) {
          const key = (cx + 4096) * 8192 + (cz + 4096);
          const list = this.railGrid.get(key);
          if (list) list.push(r);
          else this.railGrid.set(key, [r]);
        }
      }
    }
  }

  private collectOutputs(u: VillagerUpdate): void {
    this.colliders.length = 0;
    this.walkerPoints.length = 0;
    this.crosserPoints.length = 0;
    let n = 0;
    for (const v of this.villagers) {
      this.walkerPoints.push(v);
      if (v.mode === 'waitCross' || v.mode === 'cross' || (v.mode === 'escort' && v.buddy && (v.buddy.mode === 'cross' || v.buddy.mode === 'waitCross'))) this.crosserPoints.push(v);
      // Seated people are inside the bench's own collider already
      if (v.mode === 'sit') continue;
      if (Math.abs(v.x - u.moverX) > 90 || Math.abs(v.z - u.moverZ) > 90) continue;
      const r = v.look.kind === 'kid' ? 0.18 : 0.24 * v.look.w;
      let box = this.colliderPool[n];
      if (!box) {
        box = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: 'villager' };
        this.colliderPool[n] = box;
      }
      n++;
      box.minX = v.x - r;
      box.maxX = v.x + r;
      box.minZ = v.z - r;
      box.maxZ = v.z + r;
      this.colliders.push(box);
    }
  }

  // ------------------------------------------------------------ animation & drawing

  private pose(v: Villager, dt: number, snap: boolean): void {
    const t = this.tgt;
    t.fill(0);
    const sp = v.speed;
    const walking = sp > 0.08 || v.mode === 'walk' || v.mode === 'cross' || v.mode === 'dodge' || v.mode === 'return' || v.mode === 'wander';
    if (v.mode === 'sit') {
      for (let s = 0; s < 2; s++) {
        t[J_HIP + s] = 1.45;
        t[J_KNEE + s] = -1.35;
        t[J_SH_X + s] = 0.42;
        t[J_SH_Z + s] = (s === 0 ? -1 : 1) * 0.08;
        t[J_EL + s] = 0.7;
      }
      t[J_HIP_Z] = 0.1;
      t[J_LEAN] = -0.04 + v.look.stoop * 0.5;
    } else if (walking && sp > 0.08) {
      const run = THREE.MathUtils.smoothstep(sp, 2.0, 4.6);
      const mix = (a: number, b: number): number => a + (b - a) * run;
      const stride = mix(1.4, 2.4) * v.look.h;
      v.phase += ((sp * dt) / stride) * Math.PI * 2;
      const p = v.phase;
      const amount = THREE.MathUtils.clamp(sp / 1.1, 0, 1);
      const hipAmp = mix(0.42, 0.72) * amount * (v.look.kind === 'elder' ? 0.75 : 1);
      const kneeAmp = mix(0.7, 1.35) * amount;
      const armAmp = mix(0.4, 0.85) * amount;
      for (let s = 0; s < 2; s++) {
        const lp = p + (s === 1 ? 0 : Math.PI);
        t[J_HIP + s] = Math.sin(lp) * hipAmp + 0.12 * run * amount;
        t[J_KNEE + s] = -(Math.max(0, Math.cos(lp)) * kneeAmp + mix(0.06, 0.25) * amount);
        t[J_SH_X + s] = -Math.sin(lp) * armAmp + 0.1 * run;
        t[J_SH_Z + s] = (s === 0 ? -1 : 1) * 0.07;
        t[J_EL + s] = mix(0.22, 1.35) * Math.max(0.3, amount);
      }
      t[J_BOB] = -Math.abs(Math.cos(p)) * mix(0.03, 0.07) * amount;
      t[J_LEAN] = mix(0.04, 0.2) * amount;
      t[J_TWIST] = Math.sin(p) * 0.12 * amount;
    } else {
      // Standing: weight shifts, breathing, arms hanging
      for (let s = 0; s < 2; s++) {
        t[J_SH_X + s] = Math.sin(v.idle * 1.3 + s) * 0.025;
        t[J_SH_Z + s] = (s === 0 ? -1 : 1) * 0.06;
        t[J_EL + s] = 0.12;
        t[J_HIP + s] = s === 0 ? 0.03 : -0.02;
      }
      t[J_BOB] = Math.sin(v.idle * 2) * 0.004;
      if (v.mode === 'waitCross') t[J_HEAD_Y] = v.headTarget;
      if ((v.mode === 'chat' || v.mode === 'meet') && v.gesture > 0) {
        // Talking with one hand
        t[J_SH_X + 1] = 0.35 + Math.sin(v.idle * 2.6) * 0.18;
        t[J_EL + 1] = 1.05 + Math.sin(v.idle * 3.4) * 0.25;
      }
      if (v.mode === 'fish') {
        t[J_SH_X + 1] = 0.75;
        t[J_SH_Z + 1] = 0.12;
        t[J_EL + 1] = 0.55;
        t[J_SH_X] = 0.6;
        t[J_SH_Z] = -0.2;
        t[J_EL] = 1.0;
      }
    }
    // Hurrying through the rain without an umbrella: hunched, head down
    if (walking && v.speed > v.look.pace * 1.3 && !v.umbrella) {
      t[J_LEAN] += 0.12;
      t[J_HEAD_X] += 0.18;
    }
    if (v.mode !== 'waitCross') t[J_HEAD_Y] = v.headTarget * (walking ? (v.buddy ? 0.8 : 0.3) : 1);
    t[J_LEAN] += v.look.stoop;
    t[J_HEAD_X] += -v.look.stoop * 0.6;
    // A bag in the left hand damps that arm's swing
    if (v.look.bag && v.mode !== 'sit') {
      t[J_SH_X] *= 0.35;
      t[J_EL] = 0.1;
      t[J_SH_Z] = -0.12;
    }
    if (v.umbrella) {
      t[J_SH_X + 1] = 0.5;
      t[J_SH_Z + 1] = 0.05;
      t[J_EL + 1] = 1.25;
    }
    // Where they look: something that caught their eye comes before the rest
    if (v.gaze > 0 && v.gazeDelay <= 0) {
      const a = this.bearing(v, v.gazeX, v.gazeZ);
      if (Math.abs(a) < 2.2) {
        t[J_HEAD_Y] = THREE.MathUtils.clamp(a, -1.1, 1.1);
        if (Math.abs(a) > 0.9 && sp < 0.1) t[J_TWIST] += (Math.abs(a) - 0.9) * Math.sign(a) * 0.5;
      }
    }
    if (v.act) this.poseGesture(v, t);
    // Startled: hands up, leaning away
    if (v.startle > 0) {
      const k = v.startle;
      for (let s = 0; s < 2; s++) {
        t[J_SH_X + s] += (1.25 - t[J_SH_X + s]) * k;
        t[J_SH_Z + s] += ((s === 0 ? -1 : 1) * 0.35 - t[J_SH_Z + s]) * k;
        t[J_EL + s] += (1.5 - t[J_EL + s]) * k;
      }
      t[J_LEAN] -= 0.12 * k;
    }
    const k = snap ? 1 : 1 - Math.exp(-dt * 12);
    for (let i = 0; i < J_COUNT; i++) v.j[i] += (t[i] - v.j[i]) * k;
  }

  private poseGesture(v: Villager, t: Float32Array): void {
    // The free hand: the right one unless it holds an umbrella
    const s = v.umbrella ? 0 : 1;
    const out = s === 0 ? -1 : 1;
    switch (v.act) {
      case 'photo':
        // Camera up to the eyes in both hands, then down again
        if (v.actTime < v.actLength - 0.5) {
          for (let k = 0; k < 2; k++) {
            t[J_SH_X + k] = 1.48;
            t[J_SH_Z + k] = (k === 0 ? 1 : -1) * 0.34;
            t[J_EL + k] = 1.2;
          }
          t[J_HEAD_X] = 0.05;
          t[J_LEAN] = v.mode === 'sit' ? t[J_LEAN] : 0.03;
        }
        break;
      case 'angry':
        // A fist shaken at them, the body behind it
        t[J_SH_X + s] = 2.15 + Math.sin(v.actTime * 11) * 0.42;
        t[J_SH_Z + s] = out * 0.22;
        t[J_EL + s] = 0.95 + Math.sin(v.actTime * 11 + 0.7) * 0.4;
        t[J_LEAN] += 0.1 + Math.sin(v.actTime * 5.5) * 0.04;
        t[J_HEAD_Y] += Math.sin(v.actTime * 6) * 0.16;
        break;
      case 'wave':
        t[J_SH_X + s] = 2.5;
        t[J_SH_Z + s] = out * (0.3 + Math.sin(v.actTime * 9) * 0.32);
        t[J_EL + s] = 0.35;
        break;
      case 'cheer':
        for (let k = 0; k < 2; k++) {
          t[J_SH_X + k] = 2.75 + Math.sin(v.actTime * 10 + k) * 0.18;
          t[J_SH_Z + k] = (k === 0 ? -1 : 1) * 0.3;
          t[J_EL + k] = 0.3;
        }
        break;
      case 'thanks':
        t[J_SH_X + s] = 1.35;
        t[J_SH_Z + s] = out * 0.25;
        t[J_EL + s] = 1.35;
        break;
      case 'nod':
        t[J_HEAD_X] -= Math.sin(Math.min(1, v.actTime / 0.7) * Math.PI) * 0.34;
        break;
    }
  }

  /** parent × T(x, y, z) × R(rx, ry, rz) into `out`. */
  private joint(out: THREE.Matrix4, parent: THREE.Matrix4, x: number, y: number, z: number, rx: number, ry: number, rz: number): THREE.Matrix4 {
    this.euler.set(rx, ry, rz);
    this.mLocal.makeRotationFromEuler(this.euler);
    this.mLocal.setPosition(x, y, z);
    return out.multiplyMatrices(parent, this.mLocal);
  }

  private put(id: PartId, m: THREE.Matrix4, c: THREE.Color): void {
    const mesh = this.meshes.get(id)!;
    const i = this.counts.get(id)!;
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c);
    this.counts.set(id, i + 1);
  }

  private draw(u: VillagerUpdate, dt: number): void {
    for (const id of PART_IDS) this.counts.set(id, 0);
    const near2 = CROWD.animNear * CROWD.animNear;
    const draw2 = CROWD.draw * CROWD.draw;
    const rodDir = this.rodDir;
    for (const v of this.villagers) {
      const dx = v.x - u.viewX;
      const dz = v.z - u.viewZ;
      const d2 = dx * dx + dz * dz;
      if (d2 > draw2) continue;
      // Far away: the animation moves on every third frame (with that frame's whole step)
      if (d2 > near2) {
        v.animSkip = (v.animSkip + 1) % 3;
        if (v.animSkip === 0) this.pose(v, dt * 3, true);
      } else this.pose(v, dt, false);
      this.writeVillager(v, rodDir);
    }
    for (const id of PART_IDS) {
      const mesh = this.meshes.get(id)!;
      const n = this.counts.get(id)!;
      mesh.count = n;
      mesh.visible = n > 0;
      if (n > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private writeVillager(v: Villager, rodDir: THREE.Vector3): void {
    const L = v.look;
    const j = v.j;
    const sitting = v.mode === 'sit';
    // Seated: the seat of the trousers rests on the seat top
    const rootY = sitting ? v.y + 0.1 * L.h - HIP_Y * L.h : v.y;
    this.v3.set(v.x, rootY, v.z);
    this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, v.heading);
    this.s3.set(L.w, L.h, L.w);
    this.mRoot.compose(this.v3, this.q, this.s3);

    this.joint(this.mPelvis, this.mRoot, 0, HIP_Y + j[J_BOB], 0, 0, -j[J_TWIST] * 0.5, 0);
    this.put('hips', this.mPelvis, L.bottom);
    if (L.skirt) this.put('skirt', this.mPelvis, L.bottom);
    this.joint(this.mSpine, this.mPelvis, 0, 0.08, 0, -j[J_LEAN], j[J_TWIST], 0);
    this.put('torso', this.mSpine, L.top);
    if (L.backpack) this.put('backpack', this.mSpine, L.backpack);
    this.joint(this.mHead, this.mSpine, 0, 0.5, 0, j[J_HEAD_X] + j[J_LEAN] * 0.5, j[J_HEAD_Y], 0);
    this.put('head', this.mHead, L.skin);
    this.put('hair', this.mHead, L.hair);
    if (L.hat) this.put('hat', this.mHead, L.hat);

    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      this.joint(this.mA, this.mSpine, side * 0.194, 0.4, 0, j[J_SH_X + s], 0, j[J_SH_Z + s]);
      this.put('upperArm', this.mA, L.top);
      this.joint(this.mB, this.mA, 0, -UPPER_ARM, 0, j[J_EL + s], 0, 0);
      this.put('forearm', this.mB, L.top);
      this.put('hand', this.mB, L.skin);
      if (v.act === 'photo') {
        // Held level between the two hands
        this.s3.set(0, -FOREARM - 0.1, 0).applyMatrix4(this.mB);
        if (s === 0) this.camHand.copy(this.s3);
        else if (v.actTime > 0.35) {
          this.camHand.add(this.s3).multiplyScalar(0.5);
          this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, v.heading);
          this.s3.set(1, 1, 1);
          this.mA.compose(this.camHand, this.q, this.s3);
          this.put('camera', this.mA, CAMERA_BODY);
        }
      }
      if (s === 0 && L.bag && !sitting) {
        if (v.act === 'photo') {
          // Both hands are needed: the bag stands on the ground beside them
          this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, v.heading);
          this.v3.set(v.x - Math.cos(v.heading) * 0.34, v.y + FOREARM + 0.41, v.z + Math.sin(v.heading) * 0.34);
          this.s3.set(1, 1, 1);
          this.mA.compose(this.v3, this.q, this.s3);
          this.put('bag', this.mA, L.bag);
        } else this.put('bag', this.mB, L.bag);
      }
      if (s === 1 && (v.umbrella || v.mode === 'fish')) {
        // The grip is in the right hand; the umbrella stands upright, the rod points out over the water
        this.v3.set(0, -FOREARM - 0.08, 0).applyMatrix4(this.mB);
        if (v.umbrella) {
          this.q.identity();
          this.s3.set(1, L.h, 1);
          this.mA.compose(this.v3, this.q, this.s3);
          this.put('umbrella', this.mA, L.umbrella);
        } else {
          rodDir.set(-Math.sin(v.heading) * 0.8, 0.6, -Math.cos(v.heading) * 0.8).normalize();
          this.q.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, rodDir);
          this.s3.set(1, 1, 1);
          this.mA.compose(this.v3, this.q, this.s3);
          this.put('rod', this.mA, L.shoe);
        }
      }
    }
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      this.joint(this.mA, this.mPelvis, side * 0.088, 0, 0, j[J_HIP + s], 0, side * j[J_HIP_Z]);
      this.put('thigh', this.mA, L.legs);
      this.joint(this.mB, this.mA, 0, -THIGH, 0, j[J_KNEE + s], 0, 0);
      this.put('shin', this.mB, L.legs);
      this.put('shoe', this.mB, L.shoe);
    }
  }
}
