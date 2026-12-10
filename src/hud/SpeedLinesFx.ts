import * as THREE from 'three';

/**
 * High-speed comic / Star Wars hyperspace radial speed lines for the car.
 *
 * Rendered as a single WebGL draw call (72 triangles desktop / 44 mobile) in
 * clip-space NDC via a lightweight unlit ShaderMaterial — zero DOM <canvas>,
 * zero browser compositor layer, zero per-frame CPU vertex work, and zero
 * shader recompilation when lights change.
 */

const SPEED_START_KMH = 105;
const SPEED_FULL_KMH = 200;

const VERTEX_SHADER = /* glsl */ `
  attribute float aAngle;
  attribute vec4 aSeed;   // x: phase0, y: speedMult, z: len, w: halfWidthPx
  attribute vec3 aMeta;   // x: threshold, y: alphaMult, z: coolFlag

  uniform float uPhase;
  uniform float uIntensity;
  uniform float uSteer;
  uniform float uAspect;
  uniform float uInvH;
  uniform float uDark;
  uniform float uFog;

  varying float vAlpha;
  varying float vCool;
  varying float vEdge;

  void main() {
    float corner = position.x; // 0.0 = inner tail tip, -1.0 / +1.0 = outer head corners
    float threshold = aMeta.x;
    float localFade = clamp((uIntensity - threshold) / 0.28, 0.0, 1.0);
    if (localFade <= 0.001) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
      vAlpha = 0.0;
      vCool = 0.0;
      vEdge = 0.0;
      return;
    }

    float streakLen = aSeed.z * (0.65 + uIntensity * 0.75);
    float cycle = 1.12 + streakLen;
    float r = mod(aSeed.x + uPhase * aSeed.y, cycle);
    float t0 = max(0.0, r - streakLen);
    float t1 = min(1.08, r);
    if (t1 <= t0 + 0.005) {
      gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
      vAlpha = 0.0;
      vCool = 0.0;
      vEdge = 0.0;
      return;
    }

    // Center vanishing point in NDC (slightly above screen center, nudged into turns)
    float cx = -clamp(uSteer * 0.16, -0.09, 0.09);
    float cy = 0.12;

    // Work in height-normalized screen units so rays and widths are isotropic
    float maxR = length(vec2(uAspect + abs(cx) * uAspect, 1.0 + abs(cy)));
    float rInner = maxR * (0.36 - uIntensity * 0.09);
    float span = maxR * 1.12 - rInner;

    float t = (abs(corner) < 0.5) ? t0 : t1;
    // Squared radial perspective: streaks accelerate and elongate toward the screen rim
    float dist = rInner + span * (t * t * 0.55 + t * 0.45);

    float cs = cos(aAngle);
    float sn = sin(aAngle);

    float hwPx = aSeed.w * (0.65 + uIntensity * 0.85) * (0.5 + t1 * 0.9);
    float hwUnit = hwPx * 2.0 * uInvH; // CSS px -> height-normalized NDC units

    float px = cs * dist - sn * (corner * hwUnit);
    float py = sn * dist + cs * (corner * hwUnit);

    gl_Position = vec4(cx + px / uAspect, cy + py, 0.0, 1.0);

    float radialFade = clamp(t0 * 5.0 + 0.25, 0.0, 1.0) * clamp((1.12 - t0) * 3.5, 0.0, 1.0);
    float fogAtten = 1.0 - clamp(uFog, 0.0, 1.0) * 0.35;
    float nightAtten = mix(0.92, 0.82, uDark);
    vAlpha = min(0.85, uIntensity * fogAtten * nightAtten * localFade * aMeta.y * radialFade);
    vCool = aMeta.z;
    vEdge = corner;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uDark;

  varying float vAlpha;
  varying float vCool;
  varying float vEdge;

  void main() {
    if (vAlpha <= 0.01) discard;
    // Crisp soft edge across the wedge width
    float edgeSoft = 1.0 - smoothstep(0.65, 1.0, abs(vEdge));
    vec3 dayCol = mix(vec3(1.0, 1.0, 1.0), vec3(0.82, 0.94, 1.0), vCool);
    vec3 nightCol = mix(vec3(0.88, 0.96, 1.0), vec3(0.69, 0.89, 1.0), vCool);
    vec3 col = mix(dayCol, nightCol, uDark);
    gl_FragColor = vec4(col, vAlpha * edgeSoft);
  }
`;

export class SpeedLinesFx {
  public readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uPhase: { value: number };
    uIntensity: { value: number };
    uSteer: { value: number };
    uAspect: { value: number };
    uInvH: { value: number };
    uDark: { value: number };
    uFog: { value: number };
  };
  private intensity = 0;
  private phase = 0;
  private steerBias = 0;

  constructor(scene: THREE.Scene, isMobile: boolean) {
    const count = isMobile ? 44 : 72;
    const vertCount = count * 3;
    const positions = new Float32Array(vertCount * 3);
    const angles = new Float32Array(vertCount);
    const seeds = new Float32Array(vertCount * 4);
    const metas = new Float32Array(vertCount * 3);
    const corners = [0, -1, 1];

    for (let i = 0; i < count; i++) {
      const sector = (i / count) * Math.PI * 2;
      const jitter = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * ((Math.PI * 2) / count) * 0.72;
      const angle = sector + jitter;
      const h1 = Math.abs(Math.sin(i * 78.233 + 1.3));
      const h2 = Math.abs(Math.sin(i * 45.164 + 2.7));
      const h3 = Math.abs(Math.sin(i * 93.719 + 0.5));

      const phase0 = h1 * 1.4;
      const speedMult = 1.15 + h2 * 1.15;
      const len = 0.17 + h3 * 0.24;
      const halfW = 1.0 + h1 * 1.75;
      const threshold = (((i * 7) % count) / count) * 0.72;
      const alphaMult = 0.48 + h2 * 0.52;
      const cool = i % 3 === 0 ? 1 : 0;

      for (let c = 0; c < 3; c++) {
        const v = i * 3 + c;
        positions[v * 3] = corners[c];
        angles[v] = angle;
        seeds[v * 4] = phase0;
        seeds[v * 4 + 1] = speedMult;
        seeds[v * 4 + 2] = len;
        seeds[v * 4 + 3] = halfW;
        metas[v * 3] = threshold;
        metas[v * 3 + 1] = alphaMult;
        metas[v * 3 + 2] = cool;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aAngle', new THREE.BufferAttribute(angles, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setAttribute('aMeta', new THREE.BufferAttribute(metas, 3));

    this.uniforms = {
      uPhase: { value: 0 },
      uIntensity: { value: 0 },
      uSteer: { value: 0 },
      uAspect: { value: 16 / 9 },
      uInvH: { value: 1 / 810 },
      uDark: { value: 0 },
      uFog: { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: this.uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'speed-lines-fx';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 999;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Immediately hides and resets the effect (mode switch, map jump, reset). */
  public reset(): void {
    this.intensity = 0;
    this.steerBias = 0;
    this.uniforms.uIntensity.value = 0;
    this.mesh.visible = false;
  }

  /**
   * Advances uniforms for the speed lines.
   * `active` should be true only when driving the car forward in live play (not in water, not reversing).
   */
  public update(
    dt: number,
    active: boolean,
    speedKmh: number,
    steerAngle: number,
    dark: boolean,
    fogDensity: number
  ): void {
    let target = 0;
    if (active && speedKmh > SPEED_START_KMH) {
      const t = Math.min(1, (speedKmh - SPEED_START_KMH) / (SPEED_FULL_KMH - SPEED_START_KMH));
      target = t * t * (3 - 2 * t);
    }

    const rate = target > this.intensity ? 5.5 : 7.5;
    this.intensity += (target - this.intensity) * Math.min(1, dt * rate);

    if (this.intensity < 0.004) {
      if (this.mesh.visible) this.reset();
      return;
    }

    this.mesh.visible = true;
    const speedFactor = 1.6 + this.intensity * 2.6;
    this.phase = (this.phase + dt * speedFactor) % 1000;
    this.steerBias += (steerAngle - this.steerBias) * Math.min(1, dt * 6);

    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.uniforms.uPhase.value = this.phase;
    this.uniforms.uIntensity.value = this.intensity;
    this.uniforms.uSteer.value = this.steerBias;
    this.uniforms.uAspect.value = w / h;
    this.uniforms.uInvH.value = 1 / h;
    this.uniforms.uDark.value = dark ? 1 : 0;
    this.uniforms.uFog.value = fogDensity;
  }
}
