import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { skipMatricesWhileHidden } from '../world/sceneGraph';
import { GATE_HALF, type Slalom } from './Slalom';

const navy = 0x122139;
const white = 0xf6fbff;
const orange = 0xff5414;
const aqua = 0x25d1f6;
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76 });

/** One draw per moving part, vertex colours for the panels and trim. */
function part(build: (box: (
  colour: number, x: number, y: number, z: number,
  width: number, height: number, depth: number, pitch?: number, yaw?: number, roll?: number
) => void) => void): THREE.Mesh {
  const pieces: THREE.BufferGeometry[] = [];
  build((colour, x, y, z, w, h, d, pitch = 0, yaw = 0, roll = 0) => {
    const geo = new THREE.BoxGeometry(w, h, d);
    geo.rotateX(pitch).rotateY(yaw).rotateZ(roll).translate(x, y, z);
    const tint = new THREE.Color(colour);
    const colors = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, tint.r, tint.g, tint.b);
    geo.setAttribute('color', colors);
    pieces.push(geo);
  });
  const result = new THREE.Mesh(mergeGeometries(pieces), material);
  result.castShadow = true;
  return result;
}

function athlete(ski: boolean) {
  const suit = ski ? orange : aqua;
  const rig = new THREE.Group();
  const base = part(box => {
    if (!ski) box(navy, 0, 0.03, 0, 0.31, 0.055, 1.39);
    for (const sign of [-1, 1]) {
      const x = ski ? sign * 0.18 : 0;
      const z = ski ? 0 : sign * 0.31;
      if (ski) box(navy, x, 0.025, 0, 0.115, 0.05, 1.6);
      box(suit, x, 0.09, ski ? -0.85 : sign * 0.76, ski ? 0.115 : 0.31,
        0.055, 0.22, ski ? 0.55 : -sign * 0.55);
      box(white, x, 0.145, z, 0.155, 0.18, 0.315, 0, ski ? 0 : 1.35);
      box(navy, x - (ski ? 0 : 0.06), 0.36, z - (ski ? 0.07 : 0), 0.17, 0.41, 0.17, ski ? -0.36 : 0, 0, ski ? 0 : 0.32);
      box(navy, x, 0.66, z * 0.75, 0.195, 0.42, 0.21, ski ? 0.74 : -sign * 0.45, 0, ski ? 0 : -0.55);
    }
  });
  const top = part(box => {
    box(suit, 0, 0.21, -0.07, 0.46, 0.56, 0.34, -0.36);
    box(navy, 0, 0.38, -0.11, 0.47, 0.15, 0.355, -0.36);
    box(white, 0, 0.32, -0.08, 0.48, 0.04, 0.37, -0.36);
    box(navy, 0, 0.6, -0.21, 0.26, 0.24, 0.275);
    box(navy, 0, 0.7, -0.21, 0.305, 0.17, 0.335);
    box(suit, 0, 0.768, -0.21, 0.32, 0.085, 0.33);
    box(white, 0, 0.79, -0.21, 0.065, 0.055, 0.334);
    box(orange, 0, 0.64, -0.22, 0.325, 0.071, 0.34);
    box(aqua, 0, 0.63, -0.39, 0.28, 0.102, 0.056);
    for (const sign of [-1, 1]) {
      box(suit, sign * 0.33, 0.27, -0.08, 0.165, 0.36, 0.18, 0.18, 0, sign * (ski ? 0.4 : 0.95));
      const x = sign * (ski ? 0.42 : 0.56);
      box(suit, x, 0.14, -0.18, 0.15, 0.16, 0.33, 0.25, 0, sign * 0.25);
      box(navy, x, 0.18, -0.36, 0.15, 0.17, 0.17);
      if (ski) {
        box(navy, x, -0.28, 0.16, 0.028, 1.49, 0.028, -0.86);
        box(orange, x, -0.72, 0.67, 0.12, 0.035, 0.12, -0.86);
      }
    }
  });
  top.position.set(0, 0.81, ski ? 0.085 : 0);
  top.rotation.order = 'ZXY';
  rig.add(base, top);
  return { rig, top };
}

export class WinterView {
  readonly root = new THREE.Group();
  readonly rider = new THREE.Group();
  private ski = athlete(true);
  private board = athlete(false);

  // Only the nearest gates are visible in falling snow. Recycle a small set of flags.
  private readonly flags = Array.from({ length: 4 }, (_, i) => {
    const colour = i % 2 ? 0xff2e20 : 0x0061f2;
    return [-1, 1].map(side => part(box => {
      box(colour, 0, 0.83, 0, 0.067, 1.86, 0.067);
      box(colour, side * 0.29, 1.38, 0, 0.58, 0.51, 0.035);
      box(white, side * 0.31, 1.38, 0, 0.09, 0.55, 0.045, 0, 0, -0.41);
      box(white, 0, 0.44, 0, 0.071, 0.15, 0.071);
    }));
  });
  private readonly finish = part(box => {
    for (const side of [-1, 1]) box(navy, side * 2, 1.4, 0, 0.15, 4.5, 0.15);
    for (let x = 0; x < 16; x++) {
      for (let y = 0; y < 3; y++) box((x + y) % 2 ? white : navy, x * 0.25 - 1.875, 3 + y * 0.25, 0, 0.25, 0.25, 0.1);
    }
  });

  constructor(scene: THREE.Scene) {
    // Radial contact shadow, independent of the quality tier's shadow maps.
    const disc = new THREE.CircleGeometry(1, 24);
    const tint = new THREE.BufferAttribute(new Float32Array(disc.attributes.position.count * 4), 4);
    tint.setXYZW(0, 0.02, 0.04, 0.09, 0.48);
    disc.setAttribute('color', tint);
    const shadow = new THREE.Mesh(disc, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false,
    }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.scale.set(0.62, 1.15, 1);
    this.rider.add(this.ski.rig, this.board.rig, shadow);
    this.root.add(this.rider, this.finish, ...this.flags.flat());
    skipMatricesWhileHidden(this.root);
    this.root.visible = false;
    scene.add(this.root);
  }

  placeGates(r: Slalom, place: (object: THREE.Object3D, s: number, offset: number) => void): void {
    for (let i = r.passed; i < r.passed + this.flags.length; i++) {
      const gate = r.gates[i];
      this.flags[i % this.flags.length].forEach((flag, j) => {
        flag.visible = !!gate;
        if (gate) place(flag, gate.distance, gate.offset + (j ? 1 : -1) * GATE_HALF);
      });
    }
    place(this.finish, r.length, 0);
  }

  pose(r: Slalom, pitch: number, heading: number, braking: boolean): void {
    const ski = r.sport === 'ski';
    this.ski.rig.visible = ski;
    this.board.rig.visible = !ski;
    const { top } = ski ? this.ski : this.board;
    this.rider.rotation.set(pitch, heading, 0, 'YXZ');
    const tuck = THREE.MathUtils.smoothstep(r.speed, 4, 17);
    top.rotation.set(braking ? 0.25 : -0.08 - tuck * 0.16, ski ? -0.21 * r.lean : 0.83, -0.39 * r.lean);
    this.rider.rotateY(-r.lean * (ski ? 0.14 : 0.31) + (braking ? (ski ? 0.25 : 0.8) : 0));
    this.finish.visible = r.distance > r.length - 110;
  }
}
