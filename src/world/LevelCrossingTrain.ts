import * as THREE from 'three';
import {
  ColliderBox,
  LEVEL_CROSSINGS,
  OSM_RAILWAYS,
  ROADS,
  getRailBedHeight,
  getTerrainHeight,
  pointToSegmentDistance,
} from './mapData';

/**
 * The guarded level crossing of line 139 on ul. Beskidzka: barriers, twin flashing red lamps and
 * the train they close for.
 *
 * The game opens here (see `begin`): barriers down, a train passing from the player's right to
 * their left, then the barriers lift and the road into Zarzecze is open. Afterwards a train
 * comes through every few minutes with the full cycle: lamps and bell, barriers down, train,
 * barriers up.
 */

type Phase = 'open' | 'warning' | 'lowering' | 'closed' | 'raising';

/** Region traffic must not enter while the crossing is closed (see TrafficSystem.update). */
export interface TrafficGate {
  x: number;
  z: number;
  /** Distance from the centre to each barrier, along the road. */
  half: number;
}

const BOOM_UP = 1.42; // rad
const BARRIER_OFFSET = 4.8; // m from the track centre to each barrier, along the road
const WARNING_TIME = 3.5;
const BOOM_TIME = 3.2;
const TRAIN_SPEED = 22; // m/s, ~80 km/h
const CAR_PITCH = 20.2;
const CAR_LENGTH = 19.6;
const CAR_COUNT = 3;
const BOGIE_HALF = 6.6;
const RAIL_TOP = 0.3;
const OPENING_LEAD = 3; // seconds from game start until the train reaches the crossing
const CYCLE_LEAD = 5; // seconds from barriers down until the train reaches the crossing

/** The railway as one polyline with cumulative arc lengths. */
function buildRailPath(): { pts: Array<[number, number]>; cum: number[] } {
  const parts = OSM_RAILWAYS.map((r) => r.points.map((p): [number, number] => [p[0], p[1]]));
  if (parts.length === 0) return { pts: [], cum: [] };
  const chain = parts.shift()!;
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 2;
  let grew = true;
  while (grew && parts.length > 0) {
    grew = false;
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (near(p[0], tail)) chain.push(...p.slice(1));
      else if (near(p[p.length - 1], tail)) chain.push(...p.slice(0, -1).reverse());
      else if (near(p[p.length - 1], head)) chain.unshift(...p.slice(0, -1));
      else if (near(p[0], head)) chain.unshift(...p.slice(1).reverse());
      else continue;
      parts.splice(k, 1);
      grew = true;
      break;
    }
  }
  const cum = [0];
  for (let i = 1; i < chain.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(chain[i][0] - chain[i - 1][0], chain[i][1] - chain[i - 1][1]));
  }
  return { pts: chain, cum };
}

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

export class LevelCrossingTrain {
  public readonly group = new THREE.Group();
  /** One strike of the crossing bell; (x, z) is the crossing. */
  public onBell?: (x: number, z: number) => void;
  /** The driver sounds the horn approaching the crossing; (x, z) is the front of the train. */
  public onHorn?: (x: number, z: number) => void;

  private readonly rail = buildRailPath();
  private readonly crossing = LEVEL_CROSSINGS[0] as { x: number; z: number } | undefined;
  private crossingS = 0;
  private roadDirX = 1;
  private roadDirZ = 0;
  private roadWidth = 8;

  private phase: Phase = 'open';
  private phaseTime = 0;
  private nextTrainIn = 240;
  private boomAngle = BOOM_UP;
  private flashTime = 0;
  private bellTime = 0;

  private readonly booms: THREE.Group[] = [];
  private readonly lampMats: THREE.MeshStandardMaterial[][] = [];
  private readonly barrierBoxes: ColliderBox[] = [];

  private readonly train = new THREE.Group();
  private readonly cars: THREE.Group[] = [];
  private readonly trainBoxes: ColliderBox[] = [];
  private trainActive = false;
  private trainS = 0;
  private trainDir = 1;
  private hornDone = false;
  private readonly active: ColliderBox[] = [];
  private readonly gate: TrafficGate[] = [];
  private readonly noGate: TrafficGate[] = [];

  constructor() {
    this.group.name = 'level-crossing';
    if (!this.crossing || this.rail.pts.length < 2) return;

    // Where the road meets the track, and which way the road runs there
    let best = Infinity;
    for (const r of ROADS) {
      const d = pointToSegmentDistance(this.crossing.x, this.crossing.z, r.x1, r.z1, r.x2, r.z2);
      if (d < best) {
        best = d;
        const len = Math.hypot(r.x2 - r.x1, r.z2 - r.z1) || 1;
        this.roadDirX = (r.x2 - r.x1) / len;
        this.roadDirZ = (r.z2 - r.z1) / len;
        this.roadWidth = r.width;
      }
    }
    best = Infinity;
    for (let i = 0; i < this.rail.pts.length - 1; i++) {
      const [ax, az] = this.rail.pts[i];
      const [bx, bz] = this.rail.pts[i + 1];
      const len2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((this.crossing.x - ax) * (bx - ax) + (this.crossing.z - az) * (bz - az)) / len2));
      const d = Math.hypot(this.crossing.x - ax - (bx - ax) * t, this.crossing.z - az - (bz - az) * t);
      if (d < best) {
        best = d;
        this.crossingS = this.rail.cum[i] + Math.sqrt(len2) * t;
      }
    }

    this.gate.push({ x: this.crossing.x, z: this.crossing.z, half: BARRIER_OFFSET });
    this.buildBarriers();
    this.buildTrain();
    this.group.add(this.train);
    this.train.visible = false;
    this.applyBooms();
  }

  /**
   * Opening scene: the crossing is already closed and a train is about to pass, travelling from
   * the right of someone at (x, z) facing `heading` to their left.
   */
  public begin(heading: number): void {
    if (!this.crossing) return;
    const rightX = Math.cos(heading);
    const rightZ = -Math.sin(heading);
    const [tx, tz] = this.tangentAt(this.crossingS);
    const dir = tx * rightX + tz * rightZ < 0 ? 1 : -1;
    this.phase = 'closed';
    this.phaseTime = 0;
    this.boomAngle = 0;
    this.applyBooms();
    this.launchTrain(dir, OPENING_LEAD);
  }

  /** True while the barriers are down or moving. */
  public get closed(): boolean {
    return this.phase !== 'open';
  }

  /** True once the train has cleared the crossing and the barriers are lifting or open. */
  public get trainCleared(): boolean {
    return this.phase === 'raising' || this.phase === 'open';
  }

  public update(dt: number): void {
    if (!this.crossing) return;
    this.phaseTime += dt;

    switch (this.phase) {
      case 'open':
        this.nextTrainIn -= dt;
        if (this.nextTrainIn <= 0) this.setPhase('warning');
        break;
      case 'warning':
        if (this.phaseTime >= WARNING_TIME) this.setPhase('lowering');
        break;
      case 'lowering':
        this.boomAngle = Math.max(0, BOOM_UP * (1 - this.phaseTime / BOOM_TIME));
        if (this.phaseTime >= BOOM_TIME) {
          this.setPhase('closed');
          this.launchTrain(Math.random() < 0.5 ? 1 : -1, CYCLE_LEAD);
        }
        break;
      case 'closed': {
        // Up again once the last car is well clear of the road
        const tail = this.trainS - this.trainDir * CAR_PITCH * CAR_COUNT;
        if (!this.trainActive || (tail - this.crossingS) * this.trainDir > 22) this.setPhase('raising');
        break;
      }
      case 'raising': {
        const t = Math.max(0, this.phaseTime - 1.0) / BOOM_TIME;
        this.boomAngle = Math.min(BOOM_UP, BOOM_UP * t);
        if (t >= 1) {
          this.setPhase('open');
          this.nextTrainIn = 240 + Math.random() * 200;
        }
        break;
      }
    }
    this.applyBooms();

    // Twin red lamps flash alternately; the bell keeps time with them
    const lit = this.phase !== 'open';
    this.flashTime += dt;
    const first = lit && Math.floor(this.flashTime / 0.5) % 2 === 0;
    for (const pair of this.lampMats) {
      pair[0].emissiveIntensity = lit && first ? 3.2 : 0.02;
      pair[1].emissiveIntensity = lit && !first ? 3.2 : 0.02;
    }
    if (lit) {
      this.bellTime -= dt;
      if (this.bellTime <= 0) {
        this.bellTime = 0.5;
        this.onBell?.(this.crossing.x, this.crossing.z);
      }
    } else {
      this.bellTime = 0;
    }

    if (this.trainActive) this.moveTrain(dt);
  }

  /** Front of the train and how fast it runs, for its rolling noise; null when none is about. */
  public getTrainSound(): { x: number; z: number } | null {
    if (!this.trainActive) return null;
    // The middle of the train is where the noise seems to come from
    const [x, z] = this.pointAt(this.trainS - this.trainDir * CAR_PITCH * CAR_COUNT * 0.5);
    return { x, z };
  }

  /** Solid boxes for the lowered barriers and the moving train. */
  public getColliders(): ColliderBox[] {
    this.active.length = 0;
    if (this.boomAngle < 0.75) this.active.push(...this.barrierBoxes);
    if (this.trainActive) this.active.push(...this.trainBoxes);
    return this.active;
  }

  /** The crossing as a no-entry zone for traffic while it is closed. */
  public getTrafficGates(): TrafficGate[] {
    return this.phase === 'open' ? this.noGate : this.gate;
  }

  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.phaseTime = 0;
  }

  private applyBooms(): void {
    for (const boom of this.booms) boom.rotation.z = this.boomAngle;
  }

  // ---------------------------------------------------------------------------
  // Rail path
  // ---------------------------------------------------------------------------

  private get railLength(): number {
    return this.rail.cum[this.rail.cum.length - 1];
  }

  /** Point at arc length s; beyond either end the line carries straight on. */
  private pointAt(s: number): [number, number] {
    const { pts, cum } = this.rail;
    let i = 0;
    if (s >= this.railLength) i = pts.length - 2;
    else if (s > 0) {
      while (i < pts.length - 2 && cum[i + 1] < s) i++;
    }
    const seg = cum[i + 1] - cum[i] || 1;
    const t = (s - cum[i]) / seg;
    return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
  }

  private tangentAt(s: number): [number, number] {
    const [ax, az] = this.pointAt(s - 1);
    const [bx, bz] = this.pointAt(s + 1);
    const len = Math.hypot(bx - ax, bz - az) || 1;
    return [(bx - ax) / len, (bz - az) / len];
  }

  // ---------------------------------------------------------------------------
  // Train
  // ---------------------------------------------------------------------------

  private launchTrain(dir: number, leadSeconds: number): void {
    this.trainDir = dir;
    this.trainS = this.crossingS - dir * TRAIN_SPEED * leadSeconds;
    this.trainActive = true;
    this.hornDone = false;
    this.train.visible = true;
    this.moveTrain(0);
  }

  private moveTrain(dt: number): void {
    this.trainS += this.trainDir * TRAIN_SPEED * dt;
    const toCrossing = (this.crossingS - this.trainS) * this.trainDir;
    if (!this.hornDone && toCrossing < 95) {
      this.hornDone = true;
      const [hx, hz] = this.pointAt(this.trainS);
      this.onHorn?.(hx, hz);
    }
    // Gone once the whole train has left the line (or is far down it)
    const tail = this.trainS - this.trainDir * CAR_PITCH * CAR_COUNT;
    const offLine = this.trainDir > 0 ? tail > this.railLength : tail < 0;
    if (offLine || toCrossing < -900) {
      this.trainActive = false;
      this.train.visible = false;
      return;
    }

    const parts = this.trainBoxes.length / CAR_COUNT;
    for (let k = 0; k < CAR_COUNT; k++) {
      const centre = this.trainS - this.trainDir * (k * CAR_PITCH + CAR_LENGTH / 2);
      const [fx, fz] = this.pointAt(centre + this.trainDir * BOGIE_HALF);
      const [rx, rz] = this.pointAt(centre - this.trainDir * BOGIE_HALF);
      // On the track bed: over Most kolejowy that is the deck, not the river channel under it
      const fy = getRailBedHeight(fx, fz);
      const ry = getRailBedHeight(rx, rz);
      const car = this.cars[k];
      const cx = (fx + rx) / 2;
      const cz = (fz + rz) / 2;
      car.position.set(cx, (fy + ry) / 2 + RAIL_TOP, cz);
      const dx = fx - rx;
      const dz = fz - rz;
      const span = Math.hypot(dx, dz) || 1;
      // Local -Z is the front of the car
      car.rotation.set(Math.atan2(fy - ry, span), Math.atan2(-dx, -dz), 0, 'YXZ');

      const ux = dx / span;
      const uz = dz / span;
      const partHalf = CAR_LENGTH / 2 / parts;
      const extX = 1.45 * Math.abs(uz) + partHalf * Math.abs(ux);
      const extZ = 1.45 * Math.abs(ux) + partHalf * Math.abs(uz);
      for (let p = 0; p < parts; p++) {
        const along = (2 * p + 1 - parts) * partHalf;
        const b = this.trainBoxes[k * parts + p];
        b.minX = cx + ux * along - extX;
        b.maxX = cx + ux * along + extX;
        b.minZ = cz + uz * along - extZ;
        b.maxZ = cz + uz * along + extZ;
      }
    }
  }

  /** A three-car regional electric unit, modelled in the plain low-poly style of the traffic. */
  private buildTrain(): void {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe9ecef, roughness: 0.45, metalness: 0.25 });
    const skirtMat = new THREE.MeshStandardMaterial({ color: 0x1f3a6e, roughness: 0.5, metalness: 0.2 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xf2b705, roughness: 0.5 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.12, metalness: 0.7 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x8b9199, roughness: 0.7, metalness: 0.3 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.8, metalness: 0.3 });
    const doorMat = new THREE.MeshStandardMaterial({ color: 0xf2b705, roughness: 0.5, metalness: 0.2 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d6, emissiveIntensity: 3 });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xff1a1a, emissiveIntensity: 2.2 });

    const L = CAR_LENGTH;
    for (let k = 0; k < CAR_COUNT; k++) {
      const car = new THREE.Group();
      const body = box(2.86, 2.5, L - 0.5, bodyMat, 0, 2.3, 0);
      body.castShadow = true;
      car.add(body);
      car.add(box(2.9, 0.5, L - 0.5, skirtMat, 0, 1.2, 0));
      car.add(box(2.9, 0.16, L - 0.5, stripeMat, 0, 1.56, 0));
      car.add(box(2.9, 0.86, L - 4.4, glassMat, 0, 2.72, 0));
      car.add(box(2.55, 0.3, L - 1.2, roofMat, 0, 3.68, 0));
      car.add(box(2.3, 0.55, L - 6, darkMat, 0, 0.68, 0));
      // Doors
      for (const dz of [-L * 0.27, L * 0.27]) car.add(box(2.92, 2.05, 1.35, doorMat, 0, 2.12, dz));
      // Bogies
      for (const bz of [-BOGIE_HALF, BOGIE_HALF]) car.add(box(2.3, 0.62, 3.2, darkMat, 0, 0.36, bz));
      // Corridor bellows toward the next car
      if (k < CAR_COUNT - 1) car.add(box(2.3, 2.3, 0.9, darkMat, 0, 2.25, L / 2 + 0.1));

      // Driving cabs on the two outer ends: raked nose, windscreen, lamps
      const cabEnd = k === 0 ? -1 : k === CAR_COUNT - 1 ? 1 : 0;
      if (cabEnd !== 0) {
        const zEnd = (cabEnd * (L - 0.5)) / 2;
        const nose = box(2.8, 1.5, 1.1, stripeMat, 0, 1.75, zEnd + cabEnd * 0.4);
        car.add(nose);
        const screen = box(2.5, 1.05, 0.5, glassMat, 0, 2.95, zEnd + cabEnd * 0.2);
        screen.rotation.x = -cabEnd * 0.32;
        car.add(screen);
        const lampMat = cabEnd < 0 ? headMat : tailMat;
        for (const lx of [-0.95, 0.95]) {
          car.add(box(0.3, 0.2, 0.1, lampMat, lx, 1.45, zEnd + cabEnd * 0.97));
        }
        if (cabEnd < 0) car.add(box(0.3, 0.2, 0.1, headMat, 0, 3.55, zEnd - 0.2));
      }

      // Pantograph on the middle car
      if (k === 1) {
        car.add(box(1.3, 0.12, 1.6, darkMat, 0, 3.9, 0));
        const arm = box(0.08, 1.5, 0.08, darkMat, 0, 4.45, 0.3);
        arm.rotation.x = 0.5;
        car.add(arm);
        car.add(box(1.7, 0.07, 0.3, darkMat, 0, 5.08, -0.05));
      }

      this.cars.push(car);
      this.train.add(car);
    }

    const parts = 4;
    for (let i = 0; i < CAR_COUNT * parts; i++) {
      this.trainBoxes.push({ minX: 0, maxX: 0, minZ: 0, maxZ: 0, label: 'train' });
    }
  }

  // ---------------------------------------------------------------------------
  // Barriers
  // ---------------------------------------------------------------------------

  private buildBarriers(): void {
    const lc = this.crossing!;
    const dx = this.roadDirX;
    const dz = this.roadDirZ;
    // Right-hand side of someone travelling along +dir
    const rx = -dz;
    const rz = dx;

    const postMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.5, metalness: 0.5 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.5 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf5f6f7, roughness: 0.5 });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.8 });

    const postOut = this.roadWidth / 2 + 1.1;
    const boomLen = this.roadWidth + 1.6;

    for (const side of [-1, 1]) {
      // On the right of the driver approaching from this side, boom reaching across the road
      const px = lc.x + dx * BARRIER_OFFSET * side - rx * side * postOut;
      const pz = lc.z + dz * BARRIER_OFFSET * side - rz * side * postOut;
      const bx = rx * side;
      const bz = rz * side;
      const y = getTerrainHeight(px, pz);

      const stand = new THREE.Group();
      stand.position.set(px, y, pz);
      // Object3D.rotation.y = a maps local +X to (cos a, -sin a) in (x, z)
      stand.rotation.y = Math.atan2(-bz, bx);
      const drive = box(0.5, 1.15, 0.45, postMat, 0, 0.575, 0);
      drive.castShadow = true;
      stand.add(drive);

      const boom = new THREE.Group();
      boom.position.set(0, 1.0, 0.3);
      const stripes = Math.round(boomLen / 0.6);
      const stripeLen = boomLen / stripes;
      for (let i = 0; i < stripes; i++) {
        const seg = box(stripeLen, 0.11, 0.07, i % 2 === 0 ? redMat : whiteMat, (i + 0.5) * stripeLen, 0, 0);
        seg.castShadow = true;
        boom.add(seg);
      }
      boom.add(box(0.9, 0.22, 0.16, blackMat, -0.45, 0, 0)); // counterweight
      stand.add(boom);
      this.booms.push(boom);
      this.group.add(stand);

      // Signal: mast with a black backboard and two red lamps facing the approaching driver
      const signal = new THREE.Group();
      const sx = px - bx * 0.9;
      const sz = pz - bz * 0.9;
      signal.position.set(sx, getTerrainHeight(sx, sz), sz);
      signal.rotation.y = Math.atan2(dx * side, dz * side);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.9, 8), postMat);
      mast.position.y = 1.45;
      mast.castShadow = true;
      signal.add(mast);
      signal.add(box(0.95, 0.5, 0.06, blackMat, 0, 2.55, 0.05));
      const pair: THREE.MeshStandardMaterial[] = [];
      for (const lx of [-0.24, 0.24]) {
        const mat = new THREE.MeshStandardMaterial({ color: 0x4a0d0d, emissive: 0xff1010, emissiveIntensity: 0.02 });
        const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 14), mat);
        lamp.rotation.x = Math.PI / 2;
        lamp.position.set(lx, 2.55, 0.1);
        signal.add(lamp);
        pair.push(mat);
      }
      this.lampMats.push(pair);
      this.group.add(signal);

      // Solid while down: a row of small boxes along the boom
      const count = Math.ceil(boomLen / 1.0);
      for (let i = 0; i < count; i++) {
        const along = ((i + 0.5) * boomLen) / count;
        const cx = px + bx * along;
        const cz = pz + bz * along;
        this.barrierBoxes.push({ minX: cx - 0.55, maxX: cx + 0.55, minZ: cz - 0.55, maxZ: cz + 0.55, label: 'barrier' });
      }
    }
  }
}
