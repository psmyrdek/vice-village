/**
 * Guidance in the world along the route of the run being timed (src/world/Runs.ts):
 *
 *  - a lane of chevrons flowing along the surface ahead (road, bridge deck, kerb, pier deck or
 *    water, from the shared height queries via RunRoute.surfaceY), fading in ahead of the mover
 *    and out at its far end, so the shape of the road to come reads at a glance;
 *  - the next checkpoint as a gate across the route (two posts and a banner), the one after it
 *    fainter; the last checkpoint is the finish (chequered banner);
 *  - boards with an arrow on the outside of the next bend, more of them the sharper it is; at a
 *    roundabout they stand on the island facing the entry, pointing right (the way round);
 *  - on open water (the boat), lit buoys in pairs along the course, red to port and green to
 *    starboard, close enough that the next pair shows through fog and at night.
 *
 * Two meshes, two draw calls while a run is on, none otherwise. Buffers are allocated once and
 * rewritten in place: the lane when the mover has moved a step along the route, the markers
 * when the next checkpoint or the next bend changes. Both meshes sit outside the world group
 * with identity matrices (the vertices are in world space), like PlaceBeacons. Before a run the
 * lane also previews the first stretch from a gate the player is at.
 */
import * as THREE from 'three';
import type { RunMover, RunRoute } from './Runs';

const LANE_SEGMENTS = 96;
const QUADS = 36;
/** Buoy pairs shown ahead on a water route, their spacing along it (m) and half the channel (m). */
const BUOY_PAIRS = 7;
const BUOY_STEP = 70;
const BUOY_HALF = 15;

interface MoverLook {
  /** Lane length ahead (m) and its half width (m). */
  ahead: number;
  half: number;
  /** Lane starts this far ahead of the mover (m). */
  gap: number;
  lift: number;
  /** Half width of the checkpoint gate (m) and its height (m). */
  gateHalf: number;
  gateH: number;
  /** How far ahead a bend gets its boards (m), their size (m) and spacing along the road (m). */
  turnReach: number;
  board: number;
  boardStep: number;
  /** Chevron spacing along the lane (m). */
  period: number;
  /** Lane contrast: alpha of the lane between chevrons, and how white the chevrons are. */
  base: number;
  white: number;
  /** Lit buoys along the route (water). */
  buoys: boolean;
}

const LOOK: Record<RunMover, MoverLook> = {
  car: { ahead: 260, half: 1.15, gap: 5, lift: 0.22, gateHalf: 7.5, gateH: 5.2, turnReach: 260, board: 1.5, boardStep: 9, period: 7, base: 0.16, white: 0.35, buoys: false },
  roadbike: { ahead: 170, half: 0.7, gap: 3, lift: 0.2, gateHalf: 5, gateH: 4.2, turnReach: 170, board: 1.1, boardStep: 6, period: 4.5, base: 0.16, white: 0.35, buoys: false },
  // The MTB runs are forest singletracks (src/world/mtbTrails.ts): a narrow lane, gates and bend
  // boards just off the trail's edge (inside the trees), bends announced closer
  mtb: { ahead: 110, half: 0.55, gap: 3, lift: 0.16, gateHalf: 2.2, gateH: 3.4, turnReach: 90, board: 0.75, boardStep: 4, period: 3.6, base: 0.16, white: 0.35, buoys: false },
  foot: { ahead: 80, half: 0.45, gap: 2, lift: 0.12, gateHalf: 3.2, gateH: 3.2, turnReach: 60, board: 0.8, boardStep: 3.5, period: 2.6, base: 0.16, white: 0.35, buoys: false },
  // Cyan on grey-blue water: a more solid lane with white chevrons
  boat: { ahead: 520, half: 2.6, gap: 12, lift: 0.35, gateHalf: 22, gateH: 7, turnReach: 420, board: 3, boardStep: 22, period: 14, base: 0.34, white: 0.75, buoys: true },
};

/** Marker kinds (aParams.x). */
const K_POST = 0;
const K_BANNER = 1;
const K_BOARD = 2;
const K_FINISH = 3;
const K_BUOY = 4;
/** Groups (aParams.w): faded together by uniforms. */
const G_GATE = 0;
const G_GATE2 = 1;
const G_BOARDS = 2;
/** Buoys fade with the gate group (they are shown whenever the run is). */
const G_BUOYS = G_GATE;

export class RunGuide {
  public readonly lane: THREE.Mesh;
  public readonly markers: THREE.Mesh;
  private readonly laneMat: THREE.ShaderMaterial;
  private readonly markMat: THREE.ShaderMaterial;
  private readonly lanePos: Float32Array;
  private readonly laneAlong: Float32Array;
  private readonly laneGeo: THREE.BufferGeometry;
  private readonly markGeo: THREE.BufferGeometry;
  private readonly mCenter: Float32Array;
  private readonly mAxisX: Float32Array;
  private readonly mAxisY: Float32Array;
  private readonly mParams: Float32Array;
  private readonly groupAlpha = new THREE.Vector4(0, 0, 0, 0);
  private readonly groupTarget = new THREE.Vector4(0, 0, 0, 0);

  private route: RunRoute | null = null;
  private look: MoverLook = LOOK.car;
  private laneFrom = -1;
  private laneTo = -1;
  private laneOn = false;
  private markCp = -1;
  private markTurn = -2;
  private markBuoy = -1;
  private readonly p = { x: 0, z: 0, h: 0 };
  private readonly q = { x: 0, z: 0, h: 0 };

  constructor() {
    // ---- lane: a strip of LANE_SEGMENTS quads along the route
    const verts = (LANE_SEGMENTS + 1) * 2;
    this.lanePos = new Float32Array(verts * 3);
    this.laneAlong = new Float32Array(verts * 2); // arc length, fade 0..1
    const side = new Float32Array(verts);
    const index: number[] = [];
    for (let i = 0; i <= LANE_SEGMENTS; i++) {
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
      if (i < LANE_SEGMENTS) {
        const a = i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    this.laneGeo = new THREE.BufferGeometry();
    this.laneGeo.setAttribute('position', new THREE.BufferAttribute(this.lanePos, 3).setUsage(THREE.DynamicDrawUsage));
    this.laneGeo.setAttribute('aAlong', new THREE.BufferAttribute(this.laneAlong, 2).setUsage(THREE.DynamicDrawUsage));
    this.laneGeo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    this.laneGeo.setIndex(index);
    this.laneMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x3b82f6) },
        uTime: { value: 0 },
        uPeriod: { value: 7 },
        uHalf: { value: 1 },
        uNight: { value: 0 },
        uAlpha: { value: 0 },
        uOff: { value: 0 },
        uBase: { value: 0.16 },
        uWhite: { value: 0.35 },
      },
      vertexShader: LANE_VERTEX,
      fragmentShader: LANE_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
      toneMapped: false,
      fog: false,
    });
    this.lane = new THREE.Mesh(this.laneGeo, this.laneMat);
    this.lane.name = 'run-guide-lane';
    this.lane.frustumCulled = false;
    this.lane.matrixAutoUpdate = false;
    this.lane.renderOrder = 5;

    // ---- markers: QUADS quads, each placed by centre and two half-axes (written on change)
    const mv = QUADS * 4;
    this.mCenter = new Float32Array(mv * 3);
    this.mAxisX = new Float32Array(mv * 3);
    this.mAxisY = new Float32Array(mv * 3);
    this.mParams = new Float32Array(mv * 4); // kind, direction (boards: -1 right / +1 left), alpha, group
    const corner = new Float32Array(mv * 2);
    const mIndex: number[] = [];
    for (let q = 0; q < QUADS; q++) {
      const c = [-1, -1, 1, -1, 1, 1, -1, 1];
      for (let k = 0; k < 8; k++) corner[q * 8 + k] = c[k];
      const v = q * 4;
      mIndex.push(v, v + 1, v + 2, v, v + 2, v + 3);
    }
    this.markGeo = new THREE.BufferGeometry();
    // position is required by three; the shader builds the vertex from the attributes below
    this.markGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mv * 3), 3));
    this.markGeo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    this.markGeo.setAttribute('aCenter', new THREE.BufferAttribute(this.mCenter, 3).setUsage(THREE.DynamicDrawUsage));
    this.markGeo.setAttribute('aAxisX', new THREE.BufferAttribute(this.mAxisX, 3).setUsage(THREE.DynamicDrawUsage));
    this.markGeo.setAttribute('aAxisY', new THREE.BufferAttribute(this.mAxisY, 3).setUsage(THREE.DynamicDrawUsage));
    this.markGeo.setAttribute('aParams', new THREE.BufferAttribute(this.mParams, 4).setUsage(THREE.DynamicDrawUsage));
    this.markGeo.setIndex(mIndex);
    this.markMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x3b82f6) },
        uGroup: { value: this.groupAlpha },
        uTime: { value: 0 },
        uNight: { value: 0 },
        uFogFar: { value: 620 },
      },
      vertexShader: MARK_VERTEX,
      fragmentShader: MARK_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.markers = new THREE.Mesh(this.markGeo, this.markMat);
    this.markers.name = 'run-guide-markers';
    this.markers.frustumCulled = false;
    this.markers.matrixAutoUpdate = false;
    this.markers.renderOrder = 6;
    // Visible until the shader prewarm has compiled them (main.ts hides them after it)
  }

  /** Hides both meshes (after the shader prewarm, and whenever nothing is guided). */
  public hideAll(): void {
    this.lane.visible = false;
    this.markers.visible = false;
    this.route = null;
    this.laneOn = false;
    this.laneFrom = this.laneTo = -1;
    this.markCp = -1;
    this.markTurn = -2;
    this.markBuoy = -1;
    this.groupAlpha.set(0, 0, 0, 0);
    this.groupTarget.set(0, 0, 0, 0);
    (this.laneMat.uniforms.uAlpha as { value: number }).value = 0;
  }

  private setRoute(route: RunRoute, mover: RunMover, color: number): void {
    if (this.route === route) return;
    this.route = route;
    this.look = LOOK[mover];
    (this.laneMat.uniforms.uColor.value as THREE.Color).setHex(color);
    (this.markMat.uniforms.uColor.value as THREE.Color).setHex(color);
    this.laneMat.uniforms.uPeriod.value = this.look.period;
    this.laneMat.uniforms.uHalf.value = this.look.half;
    this.laneMat.uniforms.uBase.value = this.look.base;
    this.laneMat.uniforms.uWhite.value = this.look.white;
    this.laneFrom = this.laneTo = -1;
    this.markCp = -1;
    this.markTurn = -2;
    this.markBuoy = -1;
  }

  /**
   * The run being timed: lane from `progress`, the gate of checkpoint `nextCp` (and the one
   * after), the boards of the next bend. `off` (0..1) tints the lane while off the route.
   */
  public showRun(route: RunRoute, mover: RunMover, color: number, progress: number, nextCp: number, _off: number): void {
    this.setRoute(route, mover, color);
    const L = this.look;
    // Keep the road surface clean for immersion: show checkpoint gates (and open-water buoys),
    // never the glowing on-road chevron ribbon or roadside turn boards.
    this.laneOn = false;
    this.lane.visible = false;

    const turnIdx = -1;
    // First buoy pair ahead (water routes): the pairs move on as the boat passes them
    const buoy = L.buoys ? Math.floor((progress + 15) / BUOY_STEP) + 1 : -1;
    if (nextCp !== this.markCp || turnIdx !== this.markTurn || buoy !== this.markBuoy) {
      this.markCp = nextCp;
      this.markTurn = turnIdx;
      this.markBuoy = buoy;
      this.layMarkers(route, nextCp, turnIdx, buoy);
    }
    this.groupTarget.set(1, nextCp + 1 < route.checkpoints.length ? 0.45 : 0, 0, 0);
    this.markers.visible = true;
  }

  /** Before a run: keep the road clean (the start gate itself marks the start). */
  public showPreview(route: RunRoute, mover: RunMover, color: number, _strength: number): void {
    this.setRoute(route, mover, color);
    this.laneOn = false;
    this.lane.visible = false;
    this.groupTarget.set(0, 0, 0, 0);
    this.markers.visible = false;
  }

  /** Nothing to guide: everything fades out and hides. */
  public clear(): void {
    this.laneOn = false;
    this.groupTarget.set(0, 0, 0, 0);
  }

  public get isShown(): boolean {
    return this.lane.visible || this.markers.visible;
  }

  /** Once a frame: animation, fades, day / night. */
  public update(dt: number, elapsed: number, fogFar: number, night: number): void {
    const lu = this.laneMat.uniforms;
    const mu = this.markMat.uniforms;
    lu.uTime.value = elapsed;
    mu.uTime.value = elapsed;
    lu.uNight.value = night;
    mu.uNight.value = night;
    mu.uFogFar.value = fogFar;
    const k = 1 - Math.exp(-dt * 6);
    const a = lu.uAlpha as { value: number };
    a.value += ((this.laneOn ? 1 : 0) - a.value) * k;
    const g = this.groupAlpha;
    const t = this.groupTarget;
    g.x += (t.x - g.x) * k;
    g.y += (t.y - g.y) * k;
    g.z += (t.z - g.z) * k;
    if (!this.laneOn && a.value < 0.01) this.lane.visible = false;
    if (g.x + g.y + g.z < 0.01 && t.x + t.y + t.z === 0) this.markers.visible = false;
    if (!this.lane.visible && !this.markers.visible && !this.laneOn) this.route = null;
  }

  /** Rewrites the lane between arc lengths a and b (only when it has moved a step). */
  private layLane(a: number, b: number): void {
    const route = this.route!;
    const step = this.look.ahead / LANE_SEGMENTS;
    const from = Math.floor(a / step) * step;
    if (Math.abs(from - this.laneFrom) < 1e-3 && Math.abs(b - this.laneTo) < step) return;
    this.laneFrom = from;
    this.laneTo = b;
    const half = this.look.half;
    const lift = this.look.lift;
    const span = Math.max(step, b - from);
    const p = this.p;
    for (let i = 0; i <= LANE_SEGMENTS; i++) {
      const s = Math.min(b, from + (i * span) / LANE_SEGMENTS);
      route.pointAt(s, p);
      const nx = Math.cos(p.h);
      const nz = -Math.sin(p.h);
      for (let k = 0; k < 2; k++) {
        const sd = k === 0 ? -1 : 1;
        const x = p.x + nx * half * sd;
        const z = p.z + nz * half * sd;
        const v = (i * 2 + k) * 3;
        this.lanePos[v] = x;
        this.lanePos[v + 1] = route.surfaceY(x, z) + lift;
        this.lanePos[v + 2] = z;
        const u = (i * 2 + k) * 2;
        this.laneAlong[u] = s;
        // Fade in over the first tenth, out over the last third
        const f = i / LANE_SEGMENTS;
        this.laneAlong[u + 1] = Math.min(1, f / 0.1) * Math.min(1, (1 - f) / 0.35);
      }
    }
    (this.laneGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.laneGeo.attributes.aAlong as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Rewrites the gate quads, the bend boards and the buoys (from pair `buoy` on, -1 for none). */
  private layMarkers(route: RunRoute, nextCp: number, turnIdx: number, buoy: number): void {
    this.mParams.fill(0);
    let q = 0;
    const L = this.look;
    const last = route.checkpoints.length - 1;
    // A post or board beside a bridge deck (or a raised road) stands on the deck's level, not
    // down on the water or the ground under it
    const baseY = (x: number, z: number, y0: number): number => {
      const y = route.surfaceY(x, z);
      return y < y0 - 1 ? y0 : y;
    };
    for (let g = 0; g < 2; g++) {
      const cp = nextCp + g;
      if (cp > last) break;
      route.pointAt(route.checkpoints[cp], this.p);
      const { x, z, h } = this.p;
      const nx = Math.cos(h);
      const nz = -Math.sin(h);
      const y0 = route.surfaceY(x, z);
      const group = g === 0 ? G_GATE : G_GATE2;
      const pxL = x - nx * L.gateHalf;
      const pzL = z - nz * L.gateHalf;
      const pxR = x + nx * L.gateHalf;
      const pzR = z + nz * L.gateHalf;
      const pyL = baseY(pxL, pzL, y0);
      const pyR = baseY(pxR, pzR, y0);
      // Shared top beam height so both vertical posts meet the horizontal banner flush on slopes
      const topY = Math.max(y0, pyL, pyR) + L.gateH;
      const bh = L.gateH * 0.14;
      // Vertical posts: sunk 0.25 m into the ground up to the exact top edge of the banner
      for (const [px, pz, py] of [[pxL, pzL, pyL], [pxR, pzR, pyR]] as const) {
        const bot = py - 0.25;
        const postHalf = Math.max(0.5, (topY - bot) * 0.5);
        q = this.quad(q, px, bot + postHalf, pz, 0, 0, 0, 0, postHalf, 0, K_POST, 0, group);
      }
      // Horizontal banner spanning flush between the tops of both posts
      q = this.quad(q, x, topY - bh, z, nx * L.gateHalf, 0, nz * L.gateHalf, 0, bh, 0, cp === last ? K_FINISH : K_BANNER, 0, group);
    }
    if (turnIdx >= 0 && route.turns[turnIdx].rb) {
      // Roundabout: the boards stand round the edge of the island, facing the entry, arrows right
      const t = route.turns[turnIdx];
      const rb = t.rb!;
      route.pointAt(t.s, this.p);
      const dx = rb.cx - this.p.x;
      const dz = rb.cz - this.p.z;
      const toC = Math.atan2(dz, dx);
      const r = Math.max(2, rb.island - 1.2);
      const step = Math.min(0.5, (L.boardStep * 0.6) / r);
      for (let i = -1; i <= 1 && q < QUADS; i++) {
        const a = toC + Math.PI + i * step;
        const bx = rb.cx + Math.cos(a) * r;
        const bz = rb.cz + Math.sin(a) * r;
        const by = route.surfaceY(bx, bz) + L.board * 1.25 + 0.3;
        // Its plane is the tangent of the island there
        const tx = -Math.sin(a);
        const tz = Math.cos(a);
        q = this.quad(q, bx, by, bz, tx * L.board, 0, tz * L.board, 0, L.board * 0.62, 0, K_BOARD, -1, G_BOARDS);
      }
    } else if (turnIdx >= 0) {
      const t = route.turns[turnIdx];
      const sharp = Math.abs(t.angle);
      const count = sharp > 120 ? 5 : sharp > 60 ? 4 : 3;
      const dir = t.angle > 0 ? 1 : -1;
      for (let i = 0; i < count && q < QUADS; i++) {
        const s = t.s + (i - (count - 1) / 2) * L.boardStep;
        route.pointAt(s, this.p);
        const { x, z, h } = this.p;
        // Outside of the bend: right of the route (+ along the right vector) for a left turn
        const nx = Math.cos(h);
        const nz = -Math.sin(h);
        const off = (L.gateHalf * 0.75 + L.board) * dir;
        const bx = x + nx * off;
        const bz = z + nz * off;
        const by = baseY(bx, bz, route.surfaceY(x, z)) + L.board * 1.25;
        // Board faces back along the route (its plane spans the route's width direction)
        q = this.quad(q, bx, by, bz, nx * L.board, 0, nz * L.board, 0, L.board * 0.62, 0, K_BOARD, dir, G_BOARDS);
      }
    }
    if (buoy >= 0) {
      // Buoy pairs: red to port (+1), green to starboard (-1), floating on the water
      for (let k = 0; k < BUOY_PAIRS && q < QUADS - 1; k++) {
        const s = (buoy + k) * BUOY_STEP;
        if (s > route.length - 20) break;
        route.pointAt(s, this.p);
        const { x, z, h } = this.p;
        const nx = Math.cos(h);
        const nz = -Math.sin(h);
        for (const sd of [-1, 1]) {
          const bx = x + nx * BUOY_HALF * sd;
          const bz = z + nz * BUOY_HALF * sd;
          // Right vector (nx, nz): sd = +1 is starboard
          q = this.quad(q, bx, route.surfaceY(bx, bz) + 1.5, bz, 0, 0, 0, 0, 1.7, 0, K_BUOY, -sd, G_BUOYS);
        }
      }
    }
    for (const name of ['aCenter', 'aAxisX', 'aAxisY', 'aParams']) {
      (this.markGeo.attributes[name] as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private quad(q: number, cx: number, cy: number, cz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, kind: number, dir: number, group: number): number {
    if (q >= QUADS) return q;
    for (let v = q * 4; v < q * 4 + 4; v++) {
      const i = v * 3;
      this.mCenter[i] = cx;
      this.mCenter[i + 1] = cy;
      this.mCenter[i + 2] = cz;
      this.mAxisX[i] = ax;
      this.mAxisX[i + 1] = ay;
      this.mAxisX[i + 2] = az;
      this.mAxisY[i] = bx;
      this.mAxisY[i + 1] = by;
      this.mAxisY[i + 2] = bz;
      this.mParams[v * 4] = kind;
      this.mParams[v * 4 + 1] = dir;
      this.mParams[v * 4 + 2] = 1;
      this.mParams[v * 4 + 3] = group;
    }
    return q + 1;
  }
}

const LANE_VERTEX = /* glsl */ `
  attribute vec2 aAlong;
  attribute float aSide;
  varying vec2 vAlong;
  varying float vSide;
  void main() {
    vAlong = aAlong;
    vSide = aSide;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const LANE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uPeriod;
  uniform float uHalf;
  uniform float uNight;
  uniform float uAlpha;
  uniform float uOff;
  uniform float uBase;
  uniform float uWhite;
  varying vec2 vAlong;
  varying float vSide;
  void main() {
    // Chevrons pointing along the route, flowing forward
    float u = fract((vAlong.x + abs(vSide) * uHalf * 1.1) / uPeriod - uTime * 0.9);
    float chev = smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.30, 0.38, u));
    float edge = smoothstep(0.78, 0.95, abs(vSide));
    float a = (uBase + 0.74 * chev + 0.25 * edge) * vAlong.y * uAlpha;
    if (a < 0.004) discard;
    vec3 col = mix(uColor, vec3(1.0, 0.36, 0.2), uOff * 0.85);
    col = mix(col, vec3(1.0), chev * uWhite) * (1.05 + 0.85 * uNight);
    gl_FragColor = vec4(col, clamp(a, 0.0, 0.95));
  }
`;

const MARK_VERTEX = /* glsl */ `
  uniform vec4 uGroup;
  uniform float uFogFar;
  attribute vec2 aCorner;
  attribute vec3 aCenter;
  attribute vec3 aAxisX;
  attribute vec3 aAxisY;
  attribute vec4 aParams;
  varying vec2 vUv;
  varying float vKind;
  varying float vDir;
  varying float vAlpha;
  void main() {
    int g = int(aParams.w + 0.5);
    float ga = g == 0 ? uGroup.x : g == 1 ? uGroup.y : uGroup.z;
    if (aParams.z <= 0.0 || ga < 0.003) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      return;
    }
    vec3 ax = aAxisX;
    float kind = aParams.x;
    bool buoy = kind > 3.5;
    if (kind < 0.5 || buoy) {
      // A post (or a buoy) turns about the vertical to face the camera; wider far away so it
      // stays visible
      vec2 toCam = cameraPosition.xz - aCenter.xz;
      float d = max(0.01, length(toCam));
      float w = buoy ? 0.95 * clamp(d / 90.0, 1.0, 3.5) : 0.42 * clamp(d / 120.0, 1.0, 4.0);
      ax = vec3(-toCam.y / d, 0.0, toCam.x / d) * w;
    }
    vec3 world = aCenter + ax * aCorner.x + aAxisY * aCorner.y;
    float dist = length(world - cameraPosition);
    // Buoys are lights on the water: they show through fog well past the next pair
    float reach = buoy ? max(uFogFar * 2.4, 260.0) : max(uFogFar * 1.6, 160.0);
    vAlpha = ga * (1.0 - smoothstep(reach * 0.6, reach, dist));
    vUv = aCorner * 0.5 + 0.5;
    vKind = kind;
    vDir = aParams.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const MARK_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uNight;
  varying vec2 vUv;
  varying float vKind;
  varying float vDir;
  varying float vAlpha;
  void main() {
    float a;
    vec3 col = uColor;
    if (vKind < 0.5) {
      // Post: bright core, soft edges, a light band running up it
      float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
      float band = 0.75 + 0.25 * sin(vUv.y * 18.0 - uTime * 5.0);
      a = pow(across, 0.7) * band * smoothstep(0.0, 0.05, vUv.y);
      col = mix(col, vec3(1.0), pow(across, 4.0) * 0.6);
    } else if (vKind < 1.5) {
      // Banner: chevrons pointing forward would face the player edge-on; stripes pulse instead
      float stripes = step(0.5, fract(vUv.x * 9.0 - uTime * 1.2));
      float frame = step(0.82, max(abs(vUv.y * 2.0 - 1.0), abs(vUv.x * 2.0 - 1.0) * 1.0));
      a = 0.55 + 0.3 * stripes + 0.15 * frame;
      col = mix(col, vec3(1.0), 0.25 * stripes + 0.4 * frame);
    } else if (vKind < 2.5) {
      // Board: an arrow (chevron) pointing towards the turn, on a dark plate
      float x = vDir > 0.0 ? vUv.x : 1.0 - vUv.x;
      float y = abs(vUv.y * 2.0 - 1.0);
      float c1 = abs((x - 0.28) - y * 0.32);
      float c2 = abs((x - 0.62) - y * 0.32);
      float arrow = 1.0 - smoothstep(0.08, 0.12, min(c1, c2));
      float plate = 1.0 - step(0.96, max(abs(vUv.x * 2.0 - 1.0), y));
      float pulse = 0.8 + 0.2 * sin(uTime * 6.0);
      a = max(plate * 0.72, arrow);
      col = mix(vec3(0.03, 0.05, 0.09), mix(col, vec3(1.0), 0.35) * pulse, arrow);
    } else if (vKind < 3.5) {
      // Finish banner: chequered
      float chk = mod(floor(vUv.x * 16.0) + floor(vUv.y * 3.0), 2.0);
      a = 0.9;
      col = mix(vec3(0.04), vec3(1.0), chk);
    } else {
      // Buoy: a can (red to port, green to starboard) with a white band, a short mast and a
      // flashing light on top; a dark rim keeps it readable on bright water
      vec3 body = vDir > 0.0 ? vec3(0.92, 0.1, 0.14) : vec3(0.08, 0.78, 0.3);
      float x = abs(vUv.x * 2.0 - 1.0);
      float y = vUv.y;
      float can = step(y, 0.58) * step(x, 0.78 - y * 0.3);
      float rim = can * (1.0 - step(x, 0.64 - y * 0.3)) + can * step(y, 0.05);
      float band = can * step(0.30, y) * step(y, 0.40);
      float mast = step(0.58, y) * step(y, 0.74) * step(x, 0.09);
      float r = length(vec2(x * 0.5, (y - 0.84) * 1.0));
      float flash = 0.55 + 0.45 * step(0.0, sin(uTime * 3.2 + vDir * 1.7));
      float light = (1.0 - smoothstep(0.07, 0.11, r)) * flash;
      float halo = (1.0 - smoothstep(0.08, 0.16, r)) * (0.35 + 0.65 * uNight) * flash;
      col = mix(body, vec3(1.0), band);
      col = mix(col, vec3(0.05, 0.07, 0.1), max(rim * 0.8, mast));
      col = mix(col, mix(body, vec3(1.0), 0.65) * 1.6, max(light, halo * (1.0 - can)));
      a = max(max(can, mast), max(light, halo * 0.8));
    }
    a *= vAlpha;
    if (a < 0.004) discard;
    col *= vKind > 3.5 ? 1.0 + 0.9 * uNight : vKind > 2.5 ? 1.0 + 0.4 * uNight : 1.15 + 0.8 * uNight;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;
