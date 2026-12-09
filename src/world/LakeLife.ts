import * as THREE from 'three';
import { getShoreXAtZ, getTerrainHeight, signedLakeDistance } from './mapData';
import { getWaterSurfaceY } from './lakeWater';
import { WaterFx } from '../vehicle/WaterFx';
import { CircleObstacle } from '../vehicle/WalkerPhysics';

interface Buoy {
  mesh: THREE.Object3D;
  x: number;
  z: number;
  phase: number;
}

interface Cruiser {
  group: THREE.Group;
  heel: THREE.Group;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  /** Angular speed (rad/s) around the loop; sign = direction. */
  omega: number;
  angle: number;
  foamTimer: number;
  circle: CircleObstacle;
  circle2: CircleObstacle;
}

interface Floater {
  group: THREE.Group;
  x: number;
  z: number;
  yaw: number;
  phase: number;
}

/** Swimming area off the beach south of Przystań „Halny”: z range and outer x. */
const SWIM_Z0 = -103;
const SWIM_Z1 = -38;
const SWIM_OUTER_X = 484;

/**
 * Life on Jezioro Żywieckie around Zarzecze: a buoyed swimming area off the beach with a
 * KĄPIELISKO sign, two pedalos (rowerki wodne) by the shore, and sailboats from the Halny
 * club tacking around slow loops offshore, heeled over, leaving a light wake.
 */
export class LakeLife {
  public readonly group = new THREE.Group();
  private readonly buoys: Buoy[] = [];
  private readonly cruisers: Cruiser[] = [];
  private readonly floaters: Floater[] = [];
  private readonly rope: THREE.LineSegments;
  private readonly ropeBase: Float32Array;
  private readonly staticCircles: CircleObstacle[] = [];
  private readonly circles: CircleObstacle[] = [];

  constructor() {
    // --- Swimming area buoys (red / white), joined by a floating rope ---
    const red = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.45 });
    const buoyGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const bigBuoyGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.7, 10);
    const outline: Array<[number, number]> = [];
    const step = 4.5;
    const shoreAt = (z: number) => getShoreXAtZ(z) + 9;
    for (let x = shoreAt(SWIM_Z0); x < SWIM_OUTER_X; x += step) outline.push([x, SWIM_Z0]);
    for (let z = SWIM_Z0; z < SWIM_Z1; z += step) outline.push([SWIM_OUTER_X, z]);
    for (let x = SWIM_OUTER_X; x > shoreAt(SWIM_Z1); x -= step) outline.push([x, SWIM_Z1]);
    outline.push([shoreAt(SWIM_Z1), SWIM_Z1]);

    const ropePts: number[] = [];
    outline.forEach(([x, z], i) => {
      const corner = (x === SWIM_OUTER_X && (z === SWIM_Z0 || Math.abs(z - SWIM_Z1) < step)) || i === 0 || i === outline.length - 1;
      const mesh = new THREE.Mesh(corner ? bigBuoyGeo : buoyGeo, corner ? yellow : i % 2 ? red : white);
      mesh.castShadow = true;
      this.group.add(mesh);
      this.buoys.push({ mesh, x, z, phase: Math.random() * Math.PI * 2 });
      this.staticCircles.push({ x, z, r: corner ? 0.4 : 0.3 });
      if (i > 0) {
        const [px, pz] = outline[i - 1];
        ropePts.push(px, -0.33, pz, x, -0.33, z);
      }
    });
    const ropeGeo = new THREE.BufferGeometry();
    this.ropeBase = new Float32Array(ropePts);
    ropeGeo.setAttribute('position', new THREE.Float32BufferAttribute(ropePts, 3));
    this.rope = new THREE.LineSegments(ropeGeo, new THREE.LineBasicMaterial({ color: 0xf1f5f9 }));
    this.rope.frustumCulled = false;
    this.group.add(this.rope);

    this.buildBeachSign();

    // --- Pedalos moored in the shallows just north of the swimming area ---
    for (const [z, color, yaw] of [
      [-108.5, 0xfacc15, 0.25],
      [-111.8, 0x38bdf8, -0.15],
    ] as Array<[number, number, number]>) {
      const x = getShoreXAtZ(z) + 12;
      const g = this.createPedalo(color);
      g.position.set(x, -0.3, z);
      g.rotation.y = Math.PI / 2 + yaw;
      this.group.add(g);
      this.floaters.push({ group: g, x, z, yaw: Math.PI / 2 + yaw, phase: Math.random() * 6 });
      this.staticCircles.push({ x: x + 0.9, z, r: 1.0 }, { x: x - 0.9, z, r: 1.0 });
    }

    // --- Sailboats of the Halny club on slow loops offshore ---
    const loops: Array<[number, number, number, number, number, number, number]> = [
      // cx, cz, rx, rz, speed m/s, sail colour, start angle
      [950, -300, 150, 200, 3.2, 0xffffff, 0.3],
      [900, 120, 170, 140, -2.6, 0xfb7185, 2.1],
      [1250, -600, 180, 120, 3.6, 0x38bdf8, 4.0],
    ];
    for (const [cx, cz, rx, rz, speed, sail, a0] of loops) {
      if (!this.loopIsOpenWater(cx, cz, rx, rz)) continue;
      const { group, heel } = this.createCruiser(sail);
      this.group.add(group);
      const circle = { x: cx, z: cz, r: 1.1 };
      const circle2 = { x: cx, z: cz, r: 1.1 };
      this.cruisers.push({
        group,
        heel,
        cx,
        cz,
        rx,
        rz,
        omega: speed / ((rx + rz) / 2),
        angle: a0,
        foamTimer: 0,
        circle,
        circle2,
      });
    }
  }

  /** Every sample of the loop at least 35 m from the shore. */
  private loopIsOpenWater(cx: number, cz: number, rx: number, rz: number): boolean {
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      if (signedLakeDistance(cx + Math.cos(a) * rx, cz + Math.sin(a) * rz) < 35) return false;
    }
    return true;
  }

  private buildBeachSign(): void {
    const z = -70;
    const x = getShoreXAtZ(z) - 7;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 512, 160);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, 512, 22);
    ctx.fillRect(0, 138, 512, 22);
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 64px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KĄPIELISKO', 256, 82);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const wood = new THREE.MeshStandardMaterial({ color: 0x7c5a3a, roughness: 0.9 });
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const g = new THREE.Group();
    g.position.set(x, getTerrainHeight(x, z), z);
    g.rotation.y = -Math.PI / 2; // face +Z local toward the road (west)
    for (const px of [-0.95, 0.95]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), wood);
      post.position.set(px, 1.05, 0);
      post.castShadow = true;
      g.add(post);
    }
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.72, 0.06), [wood, wood, wood, wood, face, face]);
    board.position.set(0, 1.9, 0);
    board.castShadow = true;
    g.add(board);
    this.group.add(g);
  }

  private createPedalo(color: number): THREE.Group {
    const g = new THREE.Group();
    const floatMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.45 });
    for (const side of [-0.62, 0.62]) {
      const pontoon = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 2.1, 4, 10), floatMat);
      pontoon.rotation.x = Math.PI / 2;
      pontoon.scale.set(1, 1, 0.75);
      pontoon.position.set(side, 0.12, 0);
      pontoon.castShadow = true;
      g.add(pontoon);
    }
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 1.6), bodyMat);
    deck.position.set(0, 0.36, 0.1);
    deck.castShadow = true;
    g.add(deck);
    for (const side of [-0.32, 0.32]) {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.45), bodyMat);
      seat.position.set(side, 0.62, 0.3);
      g.add(seat);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.08), bodyMat);
      back.position.set(side, 0.86, 0.54);
      back.rotation.x = -0.2;
      g.add(back);
    }
    const wheelBox = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 14, 1, false, 0, Math.PI), bodyMat);
    wheelBox.rotation.z = Math.PI / 2;
    wheelBox.position.set(0, 0.42, 0.95);
    g.add(wheelBox);
    return g;
  }

  private createCruiser(sailColor: number): { group: THREE.Group; heel: THREE.Group } {
    const group = new THREE.Group();
    const heel = new THREE.Group();
    group.add(heel);
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0x0f766e, roughness: 0.45 });
    const sailMat = new THREE.MeshStandardMaterial({ color: sailColor, roughness: 0.65, side: THREE.DoubleSide });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.6, roughness: 0.3 });

    // Pointed hull: box body + wedge bow
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.7, 4.2), hullMat);
    body.position.set(0, 0.18, 0.5);
    body.castShadow = true;
    heel.add(body);
    const bowShape = new THREE.Shape();
    bowShape.moveTo(-0.95, 0);
    bowShape.lineTo(0.95, 0);
    bowShape.lineTo(0, 1.9); // becomes -Z (forward) after the rotation below
    bowShape.closePath();
    const bowGeo = new THREE.ExtrudeGeometry(bowShape, { depth: 0.7, bevelEnabled: false });
    bowGeo.rotateX(-Math.PI / 2);
    const bow = new THREE.Mesh(bowGeo, hullMat);
    bow.position.set(0, -0.17, -1.6);
    bow.castShadow = true;
    heel.add(bow);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.1, 4.22), stripeMat);
    stripe.position.set(0, 0.42, 0.5);
    heel.add(stripe);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.45, 1.6), hullMat);
    cabin.position.set(0, 0.7, 0.1);
    cabin.castShadow = true;
    heel.add(cabin);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 7.5, 6), mastMat);
    mast.position.set(0, 4.2, -0.5);
    heel.add(mast);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), mastMat);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 1.25, 0.8);
    heel.add(boom);

    const tri = (a: number[], b: number[], c: number[]): THREE.Mesh => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, sailMat);
      m.castShadow = true;
      heel.add(m);
      return m;
    };
    // Mainsail (luff on the mast, foot on the boom) and jib to the bow
    tri([0, 1.3, -0.45], [0, 7.8, -0.45], [0, 1.3, 2.05]);
    tri([0, 1.0, -0.6], [0, 6.6, -0.6], [0, 0.9, -3.3]);
    return { group, heel };
  }

  /** Round obstacles (buoys, pedalos, sailboats) for the boat and swimmers. */
  public getCircles(): CircleObstacle[] {
    return this.circles;
  }

  public update(dt: number, t: number, fx: WaterFx, viewer: THREE.Vector3): void {
    // Buoys & rope ride the waves
    for (const b of this.buoys) {
      b.mesh.position.set(b.x, getWaterSurfaceY(b.x, b.z, t) + 0.05 + Math.sin(t * 2.2 + b.phase) * 0.04, b.z);
      b.mesh.rotation.z = Math.sin(t * 1.7 + b.phase) * 0.15;
    }
    const rp = this.rope.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rp.count; i++) {
      rp.setY(i, getWaterSurfaceY(this.ropeBase[i * 3], this.ropeBase[i * 3 + 2], t) + 0.02);
    }
    rp.needsUpdate = true;

    for (const f of this.floaters) {
      f.group.position.y = getWaterSurfaceY(f.x, f.z, t) + Math.sin(t * 1.5 + f.phase) * 0.03 - 0.05;
      f.group.rotation.z = Math.sin(t * 1.2 + f.phase) * 0.04;
      f.group.rotation.y = f.yaw + Math.sin(t * 0.3 + f.phase) * 0.12;
    }

    // Sailboats: parametric ellipse, heading along the tangent, heeled to leeward
    for (const c of this.cruisers) {
      c.angle += c.omega * dt;
      const x = c.cx + Math.cos(c.angle) * c.rx;
      const z = c.cz + Math.sin(c.angle) * c.rz;
      const tx = -Math.sin(c.angle) * c.rx * Math.sign(c.omega);
      const tz = Math.cos(c.angle) * c.rz * Math.sign(c.omega);
      const heading = Math.atan2(-tx, -tz);
      c.group.position.set(x, getWaterSurfaceY(x, z, t) - 0.12, z);
      c.group.rotation.y = heading;
      // The wind blows from the west (off the Beskidy): heel away from it
      const windSide = Math.sign(Math.cos(heading)) || 1;
      c.heel.rotation.z = THREE.MathUtils.lerp(c.heel.rotation.z, windSide * 0.2 + Math.sin(t * 0.9 + c.cx) * 0.03, Math.min(1, dt));
      c.heel.rotation.x = Math.sin(t * 1.3 + c.cz) * 0.025;
      const fx2 = -Math.sin(heading);
      const fz2 = -Math.cos(heading);
      c.circle.x = x + fx2 * 1.2;
      c.circle.z = z + fz2 * 1.2;
      c.circle2.x = x - fx2 * 1.0;
      c.circle2.z = z - fz2 * 1.0;

      // Light wake, only when someone is near enough to see it
      c.foamTimer -= dt;
      if (c.foamTimer <= 0 && Math.abs(x - viewer.x) + Math.abs(z - viewer.z) < 400) {
        c.foamTimer = 0.25;
        fx.emitFoam(x - fx2 * 2.6, z - fz2 * 2.6, heading, 0.8, 1.6, 0, 0, 0.5, 4, 0.35);
      }
    }

    // Refresh the obstacle list (no allocation: objects are reused)
    this.circles.length = 0;
    for (const s of this.staticCircles) this.circles.push(s);
    for (const c of this.cruisers) this.circles.push(c.circle, c.circle2);
  }
}
