import * as THREE from 'three';

/** A point on the car that lays smoke (one per rear tyre). */
interface Emitter {
  x: number;
  y: number;
  z: number;
  /** Fractional particles carried over between frames. */
  carry: number;
  active: boolean;
}

const ATLAS_TILES = 2; // 2 x 2 different puffs

/**
 * A 2 x 2 atlas of turbulent smoke puffs made from fractal noise.
 * A = density (ragged and wispy towards the edge, not a soft disc), R = how much light that
 * bit of the puff catches, so one sprite already has bright sunlit curls and dark folds.
 */
function makePuffTexture(): THREE.DataTexture {
  const tile = 128;
  const size = tile * ATLAS_TILES;
  const data = new Uint8Array(size * size * 4);

  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const noise = (x: number, y: number, seed: number): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, seed);
    const b = hash(xi + 1, yi, seed);
    const c = hash(xi, yi + 1, seed);
    const d = hash(xi + 1, yi + 1, seed);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, y: number, seed: number): number => {
    let sum = 0;
    let amp = 0.5;
    let f = 1;
    for (let o = 0; o < 5; o++) {
      sum += amp * noise(x * f, y * f, seed + o * 17);
      amp *= 0.5;
      f *= 2.03;
    }
    return sum / 0.96875;
  };

  for (let ty = 0; ty < ATLAS_TILES; ty++) {
    for (let tx = 0; tx < ATLAS_TILES; tx++) {
      const seed = 11 + (ty * ATLAS_TILES + tx) * 101;
      for (let y = 0; y < tile; y++) {
        for (let x = 0; x < tile; x++) {
          const u = x / (tile - 1) - 0.5;
          const v = y / (tile - 1) - 0.5;
          // Swirl the lookup with a low-frequency warp so the billows curl
          const wx = fbm(u * 3 + 5.2, v * 3 + 1.3, seed + 3) - 0.5;
          const wy = fbm(u * 3 + 9.1, v * 3 + 7.7, seed + 5) - 0.5;
          const n = fbm(u * 5 + wx * 2.2 + 20, v * 5 + wy * 2.2 + 20, seed);
          const r = Math.hypot(u, v) * 2; // 0 centre .. 1 edge
          const falloff = Math.max(0, 1 - r * r);
          // Noise eats into the puff most at the rim: ragged, wispy outline
          const density = Math.max(0, Math.min(1, falloff * 1.25 - (1 - n) * (0.25 + r * 0.95)));
          const detail = fbm(u * 9 + wx * 3 + 40, v * 9 + wy * 3 + 40, seed + 9);
          const light = Math.max(0, Math.min(1, (detail - 0.3) * 2.3));
          const i = ((ty * tile + y) * size + tx * tile + x) * 4;
          data[i] = Math.round(light * 255);
          data[i + 1] = data[i];
          data[i + 2] = data[i];
          data[i + 3] = Math.round(Math.pow(density, 0.8) * 255);
        }
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Thick, billowing tyre smoke: one pooled point-sprite cloud for the whole scene.
 * Smoke pours off the sliding tyres in a continuous stream (emission is interpolated along
 * the tyre's path, so there are no gaps at speed), is dragged along by the car for an
 * instant, then hangs, swells to several metres and slowly thins out. Off the asphalt the
 * same system throws thinner brown dust instead.
 */
export class TireSmoke {
  public readonly points: THREE.Points;

  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly sizeAttr: Float32Array;
  private readonly alphaAttr: Float32Array;
  private readonly rotAttr: Float32Array;
  private readonly colorAttr: Float32Array;
  /** x = atlas tile, y = normalised age. */
  private readonly paramAttr: Float32Array;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly peakAlpha: Float32Array;
  private readonly rotVel: Float32Array;
  /** Ground height where each puff was born: a swelling puff is lifted clear of it. */
  private readonly groundY: Float32Array;
  private cursor = 0;
  private alive = 0;
  private readonly emitters = new Map<string, Emitter>();
  private readonly material: THREE.ShaderMaterial;

  constructor(max = 900) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.sizeAttr = new Float32Array(max);
    this.alphaAttr = new Float32Array(max);
    this.rotAttr = new Float32Array(max);
    this.colorAttr = new Float32Array(max * 3);
    this.paramAttr = new Float32Array(max * 2);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max).fill(1);
    this.maxLife = new Float32Array(max).fill(1);
    this.size0 = new Float32Array(max);
    this.size1 = new Float32Array(max);
    this.peakAlpha = new Float32Array(max);
    this.rotVel = new Float32Array(max);
    this.groundY = new Float32Array(max);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizeAttr, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphaAttr, 1));
    geo.setAttribute('aRot', new THREE.BufferAttribute(this.rotAttr, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colorAttr, 3));
    geo.setAttribute('aParams', new THREE.BufferAttribute(this.paramAttr, 2));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: makePuffTexture() },
        uScale: { value: 800 },
        uLight: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aRot;
        attribute vec3 aColor;
        attribute vec2 aParams;
        uniform float uScale;
        varying float vAlpha;
        varying float vRot;
        varying vec3 vColor;
        varying vec2 vParams;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = max(0.1, -mv.z);
          gl_PointSize = aSize * uScale / dist;
          // Puffs right in front of the lens would white out the screen: thin them
          vAlpha = aAlpha * smoothstep(0.6, 3.0, dist);
          vRot = aRot;
          vColor = aColor;
          vParams = aParams;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uLight;
        varying float vAlpha;
        varying float vRot;
        varying vec3 vColor;
        varying vec2 vParams;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float s = sin(vRot);
          float k = cos(vRot);
          vec2 uv = clamp(vec2(c.x * k - c.y * s, c.x * s + c.y * k) + 0.5, 0.0, 1.0);
          float tile = vParams.x;
          vec2 cell = vec2(mod(tile, ${ATLAS_TILES}.0), floor(tile / ${ATLAS_TILES}.0));
          vec4 tx = texture2D(uMap, (cell + uv) / ${ATLAS_TILES}.0);

          // The puff does not just fade: the thin parts dissolve first, leaving wisps
          float erode = vParams.y * 0.6;
          float a = smoothstep(erode, erode + 0.3, tx.a) * vAlpha;
          if (a < 0.004) discard;

          // Sun from above: bright curls on top, dense warm-grey folds underneath
          float top = smoothstep(1.0, 0.1, gl_PointCoord.y);
          float lit = clamp(tx.r * 0.85 + top * 0.55 - 0.24, 0.0, 1.0);
          vec3 shadow = vec3(0.27, 0.245, 0.23);
          vec3 sun = vec3(1.5, 1.47, 1.4);
          gl_FragColor = vec4(mix(shadow, sun, lit * lit) * vColor * uLight, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  /**
   * Lays smoke from one tyre this frame. Call every frame while the tyre slides; stop calling
   * (or pass intensity 0) and the stream ends.
   * @param intensity 0..1 how hard the tyre is being burnt
   * @param dust thin brown dust (grass, gravel) instead of white rubber smoke
   */
  public emitFromTire(
    id: string,
    x: number,
    y: number,
    z: number,
    carVx: number,
    carVz: number,
    intensity: number,
    dust: boolean,
    dt: number
  ): void {
    let e = this.emitters.get(id);
    if (!e) {
      e = { x, y, z, carry: 0, active: false };
      this.emitters.set(id, e);
    }
    if (intensity <= 0.01) {
      e.active = false;
      return;
    }
    if (!e.active) {
      e.x = x;
      e.y = y;
      e.z = z;
      e.carry = 0;
      e.active = true;
    }

    const rate = (dust ? 45 : 70 + 90 * intensity) * Math.min(1, 0.35 + intensity);
    e.carry += rate * dt;
    const n = Math.floor(e.carry);
    e.carry -= n;
    for (let i = 0; i < n; i++) {
      // Spread the puffs along the path the tyre covered since last frame
      const t = (i + Math.random()) / n;
      const px = e.x + (x - e.x) * t;
      const py = e.y + (y - e.y) * t;
      const pz = e.z + (z - e.z) * t;
      const age = (1 - t) * dt;
      this.spawn(px, py, pz, carVx, carVz, intensity, dust, age);
    }
    e.x = x;
    e.y = y;
    e.z = z;
  }

  /**
   * One-shot burst of puffs for collisions:
   *  - 'plaster': warm pale grey-beige masonry/dust cloud when hitting a building
   *  - 'dust': light roadside dust puff (poles, trees, ground)
   *  - 'smoke': rising white-grey radiator steam/smoke from a car hood
   */
  public burst(
    x: number,
    y: number,
    z: number,
    nx: number,
    nz: number,
    count: number,
    kind: 'plaster' | 'dust' | 'smoke',
    intensity: number
  ): void {
    const r = Math.random;
    const str = Math.max(0.15, Math.min(1, intensity));
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      const i3 = i * 3;
      const spread = kind === 'smoke' ? 0.35 : 0.65;
      this.groundY[i] = y - 0.6;
      this.pos[i3] = x + (r() - 0.5) * spread;
      this.pos[i3 + 1] = y + (r() - 0.25) * (kind === 'smoke' ? 0.25 : 0.6);
      this.pos[i3 + 2] = z + (r() - 0.5) * spread;

      const side = (r() - 0.5) * 2.2;
      if (kind === 'smoke') {
        this.vel[i3] = nx * 0.6 + (r() - 0.5) * 0.9;
        this.vel[i3 + 1] = 1.6 + r() * 1.4;
        this.vel[i3 + 2] = nz * 0.6 + (r() - 0.5) * 0.9;
        this.maxLife[i] = 1.4 + r() * 1.2;
        this.size0[i] = 0.45 + r() * 0.3;
        this.size1[i] = 2.0 + r() * 1.5;
        this.peakAlpha[i] = (0.34 + r() * 0.16) * str;
        const v = 0.78 + r() * 0.2;
        this.colorAttr[i3] = v;
        this.colorAttr[i3 + 1] = v;
        this.colorAttr[i3 + 2] = v * 1.03;
      } else {
        const push = (1.4 + r() * 3.4) * (0.5 + 0.5 * str);
        this.vel[i3] = (nx - nz * side) * push;
        this.vel[i3 + 1] = 0.9 + r() * 2.4 * (0.5 + 0.5 * str);
        this.vel[i3 + 2] = (nz + nx * side) * push;
        this.maxLife[i] = (kind === 'plaster' ? 1.8 : 1.1) + r() * 1.1;
        this.size0[i] = (kind === 'plaster' ? 0.75 : 0.45) + r() * 0.35;
        this.size1[i] = (kind === 'plaster' ? 3.2 : 1.9) + r() * 1.6 * str;
        this.peakAlpha[i] = (kind === 'plaster' ? 0.48 : 0.32) * (0.65 + 0.35 * str);
        const v = 0.8 + r() * 0.22;
        if (kind === 'plaster') {
          this.colorAttr[i3] = 0.76 * v;
          this.colorAttr[i3 + 1] = 0.72 * v;
          this.colorAttr[i3 + 2] = 0.65 * v;
        } else {
          this.colorAttr[i3] = 0.62 * v;
          this.colorAttr[i3 + 1] = 0.55 * v;
          this.colorAttr[i3 + 2] = 0.44 * v;
        }
      }
      this.life[i] = 0;
      this.paramAttr[i * 2] = Math.floor(r() * ATLAS_TILES * ATLAS_TILES);
      this.paramAttr[i * 2 + 1] = 0;
      this.rotAttr[i] = r() * Math.PI * 2;
      this.rotVel[i] = (r() - 0.5) * 2.2;
    }
  }

  private spawn(
    x: number,
    y: number,
    z: number,
    carVx: number,
    carVz: number,
    intensity: number,
    dust: boolean,
    age: number
  ): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const i3 = i * 3;
    const r = Math.random;

    this.groundY[i] = y;
    this.pos[i3] = x + (r() - 0.5) * 0.3;
    this.pos[i3 + 1] = y + 0.12 + r() * 0.15;
    this.pos[i3 + 2] = z + (r() - 0.5) * 0.3;

    // The spinning tyre drags the smoke along for a moment, then the air stops it
    const drag = 0.22 + r() * 0.2;
    const a = r() * Math.PI * 2;
    const burst = 0.6 + r() * 1.6;
    this.vel[i3] = carVx * drag + Math.cos(a) * burst;
    this.vel[i3 + 1] = 0.3 + r() * r() * 4.2 + intensity * 0.6;
    this.vel[i3 + 2] = carVz * drag + Math.sin(a) * burst;

    this.life[i] = age;
    if (dust) {
      this.maxLife[i] = 1.2 + r() * 1.0;
      this.size0[i] = 0.5 + r() * 0.3;
      this.size1[i] = 2.4 + r() * 1.6;
      this.peakAlpha[i] = 0.3 + r() * 0.15;
      const v = 0.85 + r() * 0.15;
      this.colorAttr[i3] = 0.62 * v;
      this.colorAttr[i3 + 1] = 0.54 * v;
      this.colorAttr[i3 + 2] = 0.42 * v;
    } else {
      this.maxLife[i] = 2.6 + r() * 2.2 + intensity * 1.2;
      this.size0[i] = 0.8 + r() * 0.5;
      this.size1[i] = 3.2 + r() * 4.2 + intensity * 1.5;
      this.peakAlpha[i] = (0.5 + r() * 0.3) * (0.6 + 0.4 * intensity);
      // Some puffs catch the sun, some sit in the shade of the cloud
      const v = 0.62 + r() * 0.56;
      this.colorAttr[i3] = v;
      this.colorAttr[i3 + 1] = v;
      this.colorAttr[i3 + 2] = v * 1.02;
    }
    this.paramAttr[i * 2] = Math.floor(r() * ATLAS_TILES * ATLAS_TILES);
    this.paramAttr[i * 2 + 1] = 0;
    this.rotAttr[i] = r() * Math.PI * 2;
    this.rotVel[i] = (r() - 0.5) * 1.6;
  }

  /**
   * @param light 0..1 ambient brightness (smoke is only as bright as the light falling on it)
   */
  public update(dt: number, camera: THREE.PerspectiveCamera, viewportHeightPx: number, light: number): void {
    this.material.uniforms.uScale.value =
      viewportHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    this.material.uniforms.uLight.value = light;

    let alive = 0;
    const velDamp = Math.exp(-dt * 2.6);
    const riseDamp = Math.exp(-dt * 1.1);
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] >= this.maxLife[i]) {
        if (this.alphaAttr[i] !== 0) {
          this.alphaAttr[i] = 0;
          this.sizeAttr[i] = 0;
        }
        continue;
      }
      alive++;
      this.life[i] += dt;
      const t = Math.min(1, this.life[i] / this.maxLife[i]);
      const i3 = i * 3;
      this.vel[i3] *= velDamp;
      this.vel[i3 + 2] *= velDamp;
      // Hot smoke lifts off quickly, then drifts up lazily
      this.vel[i3 + 1] = this.vel[i3 + 1] * riseDamp + 0.35 * dt;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;

      // Swells fast at first, then keeps spreading slowly
      const grow = 1 - Math.pow(1 - t, 2.4);
      this.sizeAttr[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * grow;
      // Quick fade-in, long thinning tail
      const fadeIn = Math.min(1, this.life[i] / 0.12);
      const fadeOut = Math.pow(1 - t, 0.9);
      this.alphaAttr[i] = this.peakAlpha[i] * fadeIn * fadeOut;
      // Keep most of the sprite above the road so the ground does not slice it in a straight line
      const minY = this.groundY[i] + this.sizeAttr[i] * 0.3;
      if (this.pos[i3 + 1] < minY) this.pos[i3 + 1] += (minY - this.pos[i3 + 1]) * Math.min(1, dt * 6);
      this.rotAttr[i] += this.rotVel[i] * dt * (1 - t * 0.6);
      this.paramAttr[i * 2 + 1] = t;
    }

    if (alive > 0 || this.alive > 0) {
      const g = this.points.geometry;
      g.attributes.position.needsUpdate = true;
      g.attributes.aSize.needsUpdate = true;
      g.attributes.aAlpha.needsUpdate = true;
      g.attributes.aRot.needsUpdate = true;
      g.attributes.aColor.needsUpdate = true;
      g.attributes.aParams.needsUpdate = true;
    }
    this.alive = alive;
    this.points.visible = alive > 0;
  }
}
