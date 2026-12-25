import * as THREE from 'three';
import { applyDistanceFade, LOD_DISTANCES } from './DistanceLod';
import { enableInstanceRanges } from './instanceRanges';
import { dustWithSnow } from './SnowCover';

// One shared kit per building batch, facing +Z. The parts fit under the measured
// ridge and above walking height. No new footprint or ground-level supports.
const wood = 0x754327, dark = 0x41291d, edge = 0xb8834c, trim = 0xf1dfbf;

function geometry(part: 'balcony' | 'dormer' | 'hood'): THREE.BufferGeometry {
  const pos: number[] = [], colors: number[] = [];
  const cube = new THREE.BoxGeometry().toNonIndexed().getAttribute('position');
  function box(x: number, y: number, z: number, w: number, h: number, d: number, tint: number, slope = 0, board = false) {
    const color = new THREE.Color(tint);
    for (let i = 0; i < cube.count; i++) {
      // Thin balusters need just their front and back faces at street scale.
      if (board && i < 24) continue;
      const dz = cube.getZ(i) * d;
      pos.push(x + cube.getX(i) * w, y + cube.getY(i) * h - slope * dz, z + dz);
      colors.push(color.r, color.g, color.b);
    }
  }
  if (part === 'hood') {
    // White is reserved for the frosted lens, 60 cm out from the door.
    box(0, -0.035, 0.6, 0.32, 0.12, 0.26, 0xffffff);
    box(0, 0.1, 0.5, 2.45, 0.1, 1.08, 0x374150, 0.22);
    box(0, -0.1, 0.98, 2.38, 0.12, 0.11, wood);
    for (const x of [-0.88, 0.88]) {
      box(x, -0.04, 0.46, 0.12, 0.14, 0.94, dark, 0.22);
      box(x, -0.28, 0.29, 0.1, 0.13, 0.61, edge, -0.68);
    }
  } else if (part === 'balcony') {
    box(0, -0.07, 0.39, 3.08, 0.16, 0.84, dark);
    box(0, 0.01, 0.39, 3.12, 0.045, 0.86, edge);
    for (const sign of [-1, 1]) {
      box(sign * 1.43, 0.56, 0.74, 0.12, 1.12, 0.12, dark);
      box(sign * 1.43, 1.04, 0.37, 0.15, 0.08, 0.76, edge);
      box(sign * 1.43, 0.5, 0.34, 0.07, 0.75, 0.7, wood);
    }
    for (const y of [0.19, 0.86, 1.04]) box(0, y, 0.74, 3, 0.09, 0.13, y > 1 ? edge : dark);
    for (let j = -7; j <= 7; j++) box(j * 0.18, 0.52, 0.79, 0.14, 0.84, 0.04, j % 2 ? wood : 0x925432, 0, true);
  } else {
    // Shed dormer. In local metres the main roof has y = -z. The
    // rear of the cap and cheeks tuck into it even after depth scaling.
    box(0, 0.66, -0.8, 2.26, 1.34, 1.62, wood);
    box(0, 1.36, -0.8, 2.26, 0.13, 1.62, wood, 0.16);
    box(0, 1.49, -0.81, 2.54, 0.13, 2.04, 0x354352, 0.16);
    box(0, 1.29, 0.13, 2.49, 0.09, 0.11, dark);
    box(0, 0.68, 0.04, 1.91, 1.11, 0.08, trim);
    box(0, 0.68, 0.09, 1.74, 0.96, 0.03, 0x233d53);
    for (const x of [-0.29, 0.29]) box(x, 0.68, 0.12, 0.055, 0.98, 0.06, trim);
    box(0, 0.91, 0.12, 1.78, 0.05, 0.06, trim);
    box(0, 0.12, 0.1, 2, 0.08, 0.23, edge);
    for (const x of [-1.08, 1.08]) box(x, 0.64, 0.04, 0.1, 1.25, 0.13, dark);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.userData.shared = true;
  return geo;
}

const balconyGeo = geometry('balcony'), dormerGeo = geometry('dormer'), hoodGeo = geometry('hood');
const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76 });
applyDistanceFade(mat, { ...LOD_DISTANCES.bush, key: 'attic' });
dustWithSnow(mat);
const prepare = mat.onBeforeCompile;
mat.onBeforeCompile = function (shader, renderer) {
  prepare.call(this, shader, renderer);
  shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
    #include <emissivemap_fragment>
    if (vColor.b > 0.96) totalEmissiveRadiance += vec3(4.0, 2.15, 0.82) * deck.porch;
  `);
};

export class AtticDetails {
  private balconies: THREE.Matrix4[] = [];
  private dormers: THREE.Matrix4[] = [];

  private hoods: THREE.Matrix4[] = [];

  entrance(x: number, y: number, z: number, rot: number, doorX: number, halfDepth: number): void {
    const c = Math.cos(rot), s = Math.sin(rot);
    this.hoods.push(new THREE.Matrix4().makeRotationY(rot)
      .setPosition(x + doorX * c + halfDepth * s, y, z - doorX * s + halfDepth * c));
  }

  add(x: number, y: number, z: number, rot: number, length: number, span: number, height: number,
      variety: number, chimneyAlong: number, chimneyAcross: number): boolean {
    const place = (along: number, up: number, across: number, angle: number, depth: number) => {
      const c = Math.cos(rot), s = Math.sin(rot);
      return new THREE.Matrix4().makeRotationY(rot + angle).scale(new THREE.Vector3(1, 1, depth))
        .setPosition(x + along * c + across * s, y + up, z - along * s + across * c);
    };
    // Match the glazed opening in GABLE_BODY. Keep clearance below both slopes.
    const balcony = height >= 2.75 && span >= 7 && length >= 8 && variety > 0.28;
    if (balcony) {
      for (const sign of [-1, 1]) {
        this.balconies.push(place(sign * length / 2, 0, 0, sign * Math.PI / 2, 1));
      }
    }
    if (length < 7 || height < 2.55 || span < 5 || variety > 0.62) return balcony;
    const depth = span / (2 * height);
    if (depth < 0.62 || depth > 2.4) return balcony;
    const offset = length >= 12 ? length * 0.225 : 0;
    for (const side of [-1, 1]) {
      const along = side * offset;
      // Keep the entire back of the cap clear of the chimney shaft.
      if (Math.abs(along - chimneyAlong) < 1.72 && side * chimneyAcross > span * 0.43 - 1.83 * depth - 0.45) continue;
      this.dormers.push(place(along, height * 0.14, side * span * 0.43, side > 0 ? 0 : Math.PI, depth));
    }
    return balcony;
  }

  build(group: THREE.Group): void {
    const draw = (geo: THREE.BufferGeometry, matrices: THREE.Matrix4[]) => {
      if (!matrices.length) return;
      const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = mesh.receiveShadow = true;
      enableInstanceRanges(mesh, LOD_DISTANCES.bush.end);
      group.add(mesh);
    };
    draw(balconyGeo, this.balconies);
    draw(hoodGeo, this.hoods);
    draw(dormerGeo, this.dormers);
  }
}
