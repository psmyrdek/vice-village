/**
 * Light columns over the places still to find (Odkrycia), the start gates of the runs
 * (Odcinki), the finish of the run being timed, and the flare when a place is reached.
 *
 * Everything is one mesh and one draw call: each marker is a slot whose visibility, height
 * and pulse are uniforms, so nothing is rebuilt when the state changes. Columns are
 * billboards turning about the vertical axis; gates are low open cylinders standing on the
 * ground (they stay readable on a slope, where a flat ring would sink into the grass).
 *
 * A start gate's column is the strongest mark around: taller and wider than a place's, in the
 * mover's colour with white rings rising up it and a chequered band at its foot, opaque enough
 * to read against a bright sky and lit far into fog (a place's column is a soft gold glow).
 *
 * Past ~1 km (just inside the camera's far plane) a column is drawn nearer along its line of
 * sight at the same angular size, so a place across the lake still shows on the horizon. Fog
 * veils the columns later than it veils the scenery (they are lights), and they glow brighter
 * at night. The mesh is not frozen (it is not in the world group) and never moves: its matrix
 * is the identity.
 */
import * as THREE from 'three';

export const BEACON_GOLD = 0xf5b700;

const CURTAIN_SEGMENTS = 40;
/** Distance at which columns are pulled in towards the camera (inside the far plane, 1100 m). */
const MAX_DRAW_DIST = 1000;

/** Where a part takes its centre from. */
const POS_STATIC = 0;
const POS_FINISH = 1;
const POS_BURST = 2;

interface PartSpec {
  slot: number;
  kind: 'column' | 'curtain' | 'start';
  pos: number;
  x: number;
  y: number;
  z: number;
  /** Column: half width; curtain: radius (ignored for finish / burst, which use uniforms). */
  size: number;
  height: number;
  color: THREE.Color;
}

export interface BeaconMarker {
  x: number;
  y: number;
  z: number;
}

export interface GateMarker extends BeaconMarker {
  radius: number;
  color: number;
}

export class PlaceBeacons {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly slots: THREE.Vector4[];
  /** Target alpha for each slot (eased towards in update()). */
  private readonly target: Float32Array;
  private readonly armed: Float32Array;
  private readonly beaconCount: number;
  private readonly gateBase: number;
  private readonly finishSlot: number;
  private readonly burstSlot: number;
  private burstT = -1;
  private finishOn = false;

  constructor(beacons: readonly BeaconMarker[], gates: readonly GateMarker[]) {
    const parts: PartSpec[] = [];
    const gold = new THREE.Color(BEACON_GOLD);
    beacons.forEach((b, i) => {
      parts.push({ slot: i, kind: 'column', pos: POS_STATIC, x: b.x, y: b.y - 1, z: b.z, size: 3.4, height: 150, color: gold });
    });
    this.beaconCount = beacons.length;
    this.gateBase = beacons.length;
    gates.forEach((g, i) => {
      const slot = this.gateBase + i;
      const color = new THREE.Color(g.color);
      parts.push({ slot, kind: 'curtain', pos: POS_STATIC, x: g.x, y: g.y - 0.6, z: g.z, size: g.radius, height: 4.0, color });
      parts.push({ slot, kind: 'start', pos: POS_STATIC, x: g.x, y: g.y - 0.6, z: g.z, size: 2.6, height: 190, color });
    });
    this.finishSlot = this.gateBase + gates.length;
    this.burstSlot = this.finishSlot + 1;
    const slotCount = this.burstSlot + 1;
    this.target = new Float32Array(slotCount);
    this.armed = new Float32Array(slotCount);
    const white = new THREE.Color(0xffffff);
    parts.push({ slot: this.finishSlot, kind: 'curtain', pos: POS_FINISH, x: 0, y: -0.6, z: 0, size: 1, height: 3.4, color: white });
    parts.push({ slot: this.finishSlot, kind: 'column', pos: POS_FINISH, x: 0, y: -1, z: 0, size: 3.2, height: 170, color: white });
    parts.push({ slot: this.burstSlot, kind: 'curtain', pos: POS_BURST, x: 0, y: -0.4, z: 0, size: 1, height: 4, color: white });
    parts.push({ slot: this.burstSlot, kind: 'column', pos: POS_BURST, x: 0, y: -1, z: 0, size: 4.5, height: 220, color: white });

    this.slots = Array.from({ length: slotCount }, () => new THREE.Vector4(0, 1, 0, 0));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSlot: { value: this.slots },
        uFinish: { value: new THREE.Vector4(0, 0, 0, 10) },
        uFinishColor: { value: new THREE.Color(0xffffff) },
        uBurst: { value: new THREE.Vector4(0, 0, 0, 0) },
        uBurstColor: { value: new THREE.Color(BEACON_GOLD) },
        uTime: { value: 0 },
        uFogFar: { value: 620 },
        uNight: { value: 0 },
      },
      defines: { SLOT_COUNT: slotCount },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(buildGeometry(parts), this.material);
    this.mesh.name = 'place-beacons';
    this.mesh.frustumCulled = false; // the shader places the vertices
    this.mesh.renderOrder = 6;
    this.mesh.matrixAutoUpdate = false;
  }

  /** Column over discovery `i` on or off (it fades). */
  public setBeacon(i: number, on: boolean): void {
    if (i >= 0 && i < this.beaconCount) this.target[i] = on ? 1 : 0;
  }

  /** Gate `i`: hidden, standing, or armed (the player is in it on the right mover; `countdown` 0..1). */
  public setGate(i: number, state: 'hidden' | 'idle' | 'armed', countdown = 0): void {
    const slot = this.gateBase + i;
    this.target[slot] = state === 'hidden' ? 0 : 1;
    // Armed: brighter, and the column rises as the start countdown runs (0..1)
    this.armed[slot] = state === 'armed' ? 0.35 + countdown : 0;
  }

  /** The finish of the run being timed, or null. */
  public setFinish(x: number, y: number, z: number, radius: number, color: number): void;
  public setFinish(off: null): void;
  public setFinish(x: number | null, y?: number, z?: number, radius?: number, color?: number): void {
    if (x === null) {
      this.finishOn = false;
      this.target[this.finishSlot] = 0;
      return;
    }
    this.finishOn = true;
    const u = this.material.uniforms;
    (u.uFinish.value as THREE.Vector4).set(x, y!, z!, radius!);
    (u.uFinishColor.value as THREE.Color).setHex(color!);
    this.target[this.finishSlot] = 1;
  }

  /** A flare at a place the player has just reached. */
  public burst(x: number, y: number, z: number, color: number): void {
    const u = this.material.uniforms;
    (u.uBurst.value as THREE.Vector4).set(x, y, z, 0);
    (u.uBurstColor.value as THREE.Color).setHex(color);
    this.burstT = 0;
  }

  /** Ends the flare and the finish at once (vehicle change, reset). */
  public clearTransient(): void {
    this.burstT = -1;
    this.slots[this.burstSlot].x = 0;
    this.setFinish(null);
  }

  public get isFinishShown(): boolean {
    return this.finishOn;
  }

  /** Once a frame. `fogFar`: the scene fog's far distance; `night`: 0 (day) .. 1 (dark). */
  public update(dt: number, elapsed: number, fogFar: number, night: number): void {
    const u = this.material.uniforms;
    u.uTime.value = elapsed;
    u.uFogFar.value = fogFar;
    u.uNight.value = night;
    const k = 1 - Math.exp(-dt * 2.5);
    for (let i = 0; i < this.burstSlot; i++) {
      const s = this.slots[i];
      s.x += (this.target[i] - s.x) * k;
      if (s.x < 0.004 && this.target[i] === 0) s.x = 0;
      s.z += (this.armed[i] - s.z) * Math.min(1, dt * 6);
      s.y = 1 + s.z * 0.9;
    }
    // The flare: the column shoots up, a ring runs out over the ground, both fade (2.6 s)
    const b = this.slots[this.burstSlot];
    if (this.burstT >= 0) {
      this.burstT += dt / 2.6;
      const t = this.burstT;
      if (t >= 1) {
        this.burstT = -1;
        b.x = 0;
      } else {
        b.x = Math.min(1, t * 8) * (1 - t) * (1 - t);
        b.y = 0.25 + 0.75 * Math.sqrt(t);
        (u.uBurst.value as THREE.Vector4).w = 4 + t * 46; // ring radius (m)
      }
    }
  }
}

function buildGeometry(parts: PartSpec[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const center: number[] = [];
  const size: number[] = [];
  const meta: number[] = []; // slot, kind (0 column / 1 curtain), position source
  const color: number[] = [];
  const index: number[] = [];
  let v = 0;
  const vert = (p: PartSpec, px: number, py: number, pz: number): void => {
    pos.push(px, py, pz);
    center.push(p.x, p.y, p.z);
    size.push(p.size, p.height);
    meta.push(p.slot, p.kind === 'column' ? 0 : p.kind === 'curtain' ? 1 : 2, p.pos);
    color.push(p.color.r, p.color.g, p.color.b);
  };
  for (const p of parts) {
    if (p.kind !== 'curtain') {
      // x: across (-1..1), y: up (0..1)
      vert(p, -1, 0, 0);
      vert(p, 1, 0, 0);
      vert(p, 1, 1, 0);
      vert(p, -1, 1, 0);
      index.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
    } else {
      // Unit circle at the bottom and the top; z carries the angle share for the bands
      for (let i = 0; i <= CURTAIN_SEGMENTS; i++) {
        const a = (i / CURTAIN_SEGMENTS) * Math.PI * 2;
        vert(p, Math.cos(a), 0, Math.sin(a));
        vert(p, Math.cos(a), 1, Math.sin(a));
      }
      for (let i = 0; i < CURTAIN_SEGMENTS; i++) {
        const a = v + i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
      v += (CURTAIN_SEGMENTS + 1) * 2;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aCenter', new THREE.Float32BufferAttribute(center, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 2));
  geo.setAttribute('aMeta', new THREE.Float32BufferAttribute(meta, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(color, 3));
  geo.setIndex(index);
  return geo;
}

const VERTEX = /* glsl */ `
  uniform vec4 uSlot[SLOT_COUNT];
  uniform vec4 uFinish;
  uniform vec3 uFinishColor;
  uniform vec4 uBurst;
  uniform vec3 uBurstColor;
  uniform float uFogFar;

  attribute vec3 aCenter;
  attribute vec2 aSize;
  attribute vec3 aMeta;
  attribute vec3 aColor;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;

  void main() {
    vec4 s = uSlot[int(aMeta.x + 0.5)];
    if (s.x <= 0.0) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // outside the clip volume: nothing drawn
      return;
    }
    vec3 c = aCenter;
    float radius = aSize.x;
    vColor = aColor;
    if (aMeta.z > 1.5) {
      c += uBurst.xyz;
      radius = uBurst.w;
      vColor = uBurstColor;
    } else if (aMeta.z > 0.5) {
      c += uFinish.xyz;
      radius = uFinish.w;
      vColor = uFinishColor;
    }
    float kind = aMeta.y;
    vKind = kind;
    vec3 world;
    float flatDist = length(cameraPosition.xz - c.xz);
    bool start = kind > 1.5;
    if (kind < 0.5 || start) {
      // Column: turns about the vertical to face the camera, wider far away so it stays visible
      vec2 toCam = flatDist > 0.01 ? (cameraPosition.xz - c.xz) / flatDist : vec2(0.0, 1.0);
      vec3 side = vec3(-toCam.y, 0.0, toCam.x);
      float halfWidth = aSize.x * (start ? clamp(flatDist / 160.0, 1.0, 3.5) : clamp(flatDist / 220.0, 1.0, 3.0));
      world = c + side * position.x * halfWidth + vec3(0.0, position.y * aSize.y * s.y, 0.0);
      vUv = vec2(position.x, position.y);
    } else {
      world = c + vec3(position.x * radius, position.y * aSize.y * s.y, position.z * radius);
      vUv = vec2(atan(position.z, position.x) / 6.2831853 + 0.5, position.y);
    }
    vec3 rel = world - cameraPosition;
    float dist = length(rel);
    // Fog veils the lights later than the scenery; a gate is a low thing and goes sooner; a
    // start column is a beacon meant to be found and carries furthest
    float reach = start ? max(uFogFar * 6.0, 760.0) : kind < 0.5 ? max(uFogFar * 2.2, 320.0) : max(uFogFar * 1.2, 90.0);
    float fade = 1.0 - smoothstep(reach * 0.45, reach, dist);
    vAlpha = s.x * fade;
    // A column the camera stands in (or right by) would fill the view: it thins out up close
    if (kind < 0.5 || start) vAlpha *= smoothstep(aSize.x * 4.0, aSize.x * 13.0, flatDist);
    // ... and a ring the camera is in (or at) stays a faint wall, not a tint over the whole view
    else vAlpha *= 0.25 + 0.75 * smoothstep(radius * 1.2, radius * 3.0, flatDist);
    if (dist > ${MAX_DRAW_DIST.toFixed(1)}) world = cameraPosition + rel * (${MAX_DRAW_DIST.toFixed(1)} / dist);
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uNight;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;

  void main() {
    float a;
    float core;
    if (vKind > 1.5) {
      // Start column: solid mover colour with a white-hot core, rings of white rising up it and a
      // chequered band at its foot. Opaque in the middle so it holds against a bright sky.
      float across = clamp(1.0 - abs(vUv.x), 0.0, 1.0);
      core = pow(across, 2.2);
      float up = smoothstep(0.0, 0.01, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 0.9);
      float ring = smoothstep(0.62, 0.7, fract(vUv.y * 16.0 - uTime * 0.7)) * (1.0 - smoothstep(0.86, 0.94, fract(vUv.y * 16.0 - uTime * 0.7)));
      float chk = step(vUv.y, 0.035) * mod(floor((vUv.x + 1.0) * 3.0) + floor(vUv.y * 171.0), 2.0);
      float foot = step(vUv.y, 0.035);
      a = min(1.0, 0.55 + 0.45 * pow(across, 0.6)) * smoothstep(0.0, 0.12, across) * up;
      vec3 deep = vColor * (0.62 + 0.25 * uNight);
      vec3 col = mix(deep, vec3(1.0), max(core * 0.55, ring * (0.35 + 0.6 * across)));
      col = mix(col, vec3(chk), foot * 0.9);
      a = max(a, foot * 0.95 * smoothstep(0.0, 0.12, across));
      a *= vAlpha;
      if (a < 0.004) discard;
      gl_FragColor = vec4(col * (1.15 + 0.7 * uNight), clamp(a, 0.0, 1.0));
      return;
    }
    if (vKind < 0.5) {
      float across = clamp(1.0 - abs(vUv.x), 0.0, 1.0);
      core = pow(across, 3.0);
      float up = smoothstep(0.0, 0.03, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.4);
      float bands = 0.82 + 0.18 * sin(vUv.y * 70.0 - uTime * 3.0);
      a = min(1.0, 0.9 * pow(across, 0.8) + 0.6 * core) * up * bands;
    } else {
      core = 0.0;
      float up = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.6) * smoothstep(0.0, 0.12, vUv.y);
      float bands = 0.7 + 0.3 * sin(vUv.x * 6.2831853 * 12.0 + uTime * 2.2);
      a = up * bands * 0.85;
    }
    a *= vAlpha;
    if (a < 0.004) discard;
    vec3 col = mix(mix(vColor, vColor * vColor, 0.55), vec3(1.0), core * 0.5 * uNight) * (1.25 + 0.75 * uNight);
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;
