import { FEATURES } from '../debug/features';
import { snowCover } from './SnowCover';
import { sunSouth } from './SunPath';
import * as THREE from 'three';
import { asphaltWetness } from './ProceduralSurfaces';

export const WEATHERS = ['clear', 'cloudy', 'overcast', 'lightRain', 'storm', 'fog', 'snow'] as const;
export type WeatherState = typeof WEATHERS[number];

export function surfaceGrip(wetness: number, snowDepth: number): number {
  return 1 - Math.max(0.25 * wetness, 0.38 * snowDepth);
}

interface WeatherParams {
  cloudCover: number; // 0..1
  snow: number; // 0..1
  rain: number; // 0..1
  fog: number; // 0..1
  windSpeed: number; // m/s
  storm: number; // 0..1, lightning activity
}

export const STATE_PARAMS: Record<WeatherState, WeatherParams> = {
  clear: { cloudCover: 0.14, snow: 0, rain: 0, fog: 0, windSpeed: 2.0, storm: 0 },
  cloudy: { cloudCover: 0.5, snow: 0, rain: 0, fog: 0, windSpeed: 4.0, storm: 0 },
  overcast: { cloudCover: 0.86, snow: 0, rain: 0, fog: 0.15, windSpeed: 5.0, storm: 0 },
  lightRain: { cloudCover: 0.9, snow: 0, rain: 0.4, fog: 0.25, windSpeed: 5.5, storm: 0 },
  storm: { cloudCover: 1.0, snow: 0, rain: 1.0, fog: 0.4, windSpeed: 12.0, storm: 1 },
  snow: { cloudCover: 0.96, snow: 1, rain: 0, fog: 0.57, windSpeed: 2.4, storm: 0 },
  fog: { cloudCover: 0.45, snow: 0, rain: 0, fog: 1.0, windSpeed: 0.8, storm: 0 },
};

// Weighted next-state table; no direct jumps between clear and storm
const TRANSITIONS: Record<WeatherState, Array<[WeatherState, number]>> = {
  clear: [['cloudy', 4], ['overcast', 3], ['fog', 2]],
  cloudy: [['clear', 2], ['overcast', 3], ['lightRain', 4], ['fog', 1]],
  overcast: [['cloudy', 1], ['lightRain', 4], ['storm', 3], ['fog', 1], ['snow', 2]],
  lightRain: [['overcast', 3], ['storm', 2], ['cloudy', 2]],
  storm: [['lightRain', 4], ['overcast', 2]],
  fog: [['clear', 3], ['cloudy', 3], ['overcast', 1], ['snow', 1]],
  snow: [['overcast', 4], ['fog', 1]],
};

const STATE_TOASTS: Record<WeatherState, string> = {
  clear: 'Przejaśnia się — słońce nad Beskidami',
  cloudy: 'Chmury nadciągają znad Skrzycznego',
  overcast: 'Zachmurzenie całkowite nad Zarzeczem',
  lightRain: 'Zaczyna kropić — uważaj na mokrym asfalcie',
  storm: 'Nadciąga burza nad Jezioro Żywieckie!',
  snow: 'Śnieg nad Beskidami',
  fog: 'Mgła nad Jeziorem Żywieckim — zwolnij',
};

const MAX_DROPS = 5000;
const RAIN_BOX = new THREE.Vector3(40, 22, 40);
const CLOUD_DOME_RADIUS = 340;

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

const RAIN_VERT = /* glsl */ `
attribute vec2 aCorner;
attribute float aRand;
uniform vec3 uBox;
uniform vec3 uOffset;
uniform vec3 uVel;
uniform float uLength;
uniform float uWidth;
varying float vAlpha;
uniform float uFlakes;
varying vec2 vShape;

void main() {
  // Drops are world-stable; the box wraps around the camera
  vec3 origin = cameraPosition - uBox * 0.5;
  vec3 head = origin + mod(position * uBox + uOffset - origin, uBox);
  if (uFlakes > 0.0) {
    // Different phases and fall speeds, wrapped in world metres like rain.
    float phase = aRand * 37.0 + uFlakes * (1.1 + aRand);
    head = origin + mod(head - origin + vec3(0.38 * sin(phase),
      uFlakes * (aRand - 0.5), 0.28 * cos(phase * 0.71)), uBox);
  }
  vec3 p = head - uVel * uLength * (0.7 + 0.6 * aRand) * aCorner.y;

  vec3 toCam = p - cameraPosition;
  float dist = max(length(toCam), 1e-3);
  vec3 c = cross(normalize(uVel), toCam / dist);
  float cl = length(c);
  vec3 side = cl > 1e-4 ? c / cl : vec3(1.0, 0.0, 0.0);
  p += side * uWidth * (1.0 + dist * 0.04) * aCorner.x;

  // Fade near the camera and at the box faces so wrapping never pops
  vec2 rel = abs(head.xz - cameraPosition.xz) / (uBox.xz * 0.5);
  float edgeXZ = 1.0 - smoothstep(0.7, 1.0, max(rel.x, rel.y));
  float edgeY = 1.0 - smoothstep(0.75, 1.0, abs(head.y - cameraPosition.y) / (uBox.y * 0.5));
  vAlpha = (1.0 - aCorner.y * 0.9) * smoothstep(0.6, 2.4, dist) * edgeXZ * edgeY;
  vShape = vec2(aCorner.x, aCorner.y * 2.0 - 1.0);
  if (uFlakes > 0.0) {
    vec4 eye = viewMatrix * vec4(head, 1.0);
    float radius = (0.008 + aRand * 0.024) * (1.0 + dist * 0.065);
    eye.xy += radius * vShape;
    vAlpha = smoothstep(0.95, 2.8, dist) * edgeXZ * edgeY;
    gl_Position = projectionMatrix * eye;
    return;
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const RAIN_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlpha;
uniform float uFlakes;
varying vec2 vShape;

void main() {
  float d2 = vShape.x * vShape.x;
  if (uFlakes > 0.0) d2 += vShape.y * vShape.y;
  float a = vAlpha * uOpacity * (1.0 - d2);
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <colorspace_fragment>
}
`;

const CLOUD_VERT = /* glsl */ `
varying vec3 vDir;

void main() {
  vDir = position;
  // Dome is centred on the camera every frame without touching the scene graph
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + position, 1.0);
}
`;

const CLOUD_FRAG = /* glsl */ `
uniform vec3 uLit;
uniform vec3 uDark;
uniform vec3 uHorizon;
uniform float uCover;
uniform float uDarkness;
uniform float uOpacity;
uniform float uFlash;
uniform vec2 uOffset;
uniform vec3 uSun;
uniform float uDay;
uniform float uGold;
uniform float uClear;
varying vec3 vDir;

// Hash on small integer lattice coords (wrapped) keeps precision on mobile GPUs
float hash(vec2 i) {
  i = mod(i, 289.0);
  vec2 q = fract(i * vec2(0.1031, 0.1030));
  q += dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 r = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = r * p;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  // The horizon meets the fog exactly. Cooler high air stays blue above the amber belt.
  float up = smoothstep(0.0, 0.36, h);
  float nearSun = max(0.0, dot(d, uSun));
  float glow = nearSun * nearSun;
  glow *= glow;
  vec3 zenith = mix(vec3(0.001, 0.003, 0.014), vec3(0.014, 0.145, 0.49), uDay);
  zenith = mix(zenith, vec3(0.046, 0.075, 0.235), uGold);
  vec3 sky = mix(uHorizon, zenith, up * uClear);
  float belt = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.12, 0.41, h));
  sky += vec3(0.68, 0.13, 0.045) * uGold * uClear * belt * (0.32 + glow);

  // The sun follows the directional lights. Its halo and disc feed the existing bloom.
  float r2 = max(0.0, 2.0 - 2.0 * nearSun);
  float rim = max(fwidth(r2), 0.00001);
  float disc = 1.0 - smoothstep(0.0007 - rim, 0.0007 + rim, r2);
  float halo = 0.009 / (r2 + 0.004);
  vec3 sun = mix(vec3(1.0, 0.93, 0.75), vec3(1.0, 0.56, 0.21), uGold);
  // Forward scattering fills a wider region along the low sun's path.
  float aureole = glow * glow * (0.055 + 0.35 * uGold);
  sky += sun * (disc * 5.0 + halo + aureole) * smoothstep(-0.04, 0.06, uSun.y) * uClear;

  // A fixed stereographic sky chart. Feather each point over its pixel footprint.
  if (uDay < 0.3 && uClear > 0.0) {
    vec2 p = d.xz * (96.0 / (1.0 + h));
    vec2 cell = floor(p);
    vec2 q = fract(p) - 0.25 - 0.5 * vec2(hash(cell), hash(cell + 71.0));
    float size = max(0.035, length(fwidth(p)) * 0.65);
    float star = smoothstep(0.965, 1.0, hash(cell + 13.0)) * (1.0 - smoothstep(0.0, size, length(q)));
    sky += vec3(0.72, 0.85, 1.0) * star * (1.0 - smoothstep(0.0, 0.3, uDay))
         * uClear * smoothstep(0.04, 0.32, h);
  }

  if (h <= 0.025) {
    gl_FragColor = vec4(sky, 1.0);
    #include <colorspace_fragment>
    return;
  }
  // Perspective cloud deck. Break the soft noise contours into turbulent
  // edges, then estimate light penetration toward the current sun.
  vec2 uv = d.xz / (h + 0.12) * 1.55 + uOffset;
  float fine = vnoise(uv * 15.0 + 29.0) - 0.5;
  uv += 0.14 * vec2(fine, vnoise(uv * 8.0) - 0.5);
  float n = fbm(uv);
  float thr = mix(0.606, 0.065, uCover);
  float density = n + 0.078 * fine - thr;
  float alpha = smoothstep(-0.02, 0.095, density);
  // Clear sky needs no sunward noise probes. All derivatives above this
  // branch are evaluated before neighbouring fragments can diverge.
  if (alpha == 0.0) {
    gl_FragColor = vec4(sky, 1.0);
    #include <colorspace_fragment>
    return;
  }
  float thick = smoothstep(-0.02, 0.29, density);
  float light = 0.0;
  if (uClear * uDay > 0.001) {
    vec2 sunward = uSun.xz - d.xz * uSun.y;
    vec2 probe = uv + 0.22 * sunward;
    float shelter = 0.5 * vnoise(probe) + 0.25 * vnoise(mat2(1.6, 1.2, -1.2, 1.6) * probe);
    light = smoothstep(-0.065, 0.13, n - 0.094 - shelter) * uClear * uDay;
  }
  vec3 base = uDark * mix(vec3(0.54, 0.65, 0.85), vec3(1.0), uDarkness);
  vec3 col = mix(uLit, base, thick * (1.0 - 0.82 * light));
  // Backlit cloud rims catch direct light even as the valley enters shade.
  col += sun * (1.0 - thick) * glow * uGold * uClear * 1.4;
  col += sun * (0.46 * light + 0.21 * (1.0 - thick)) * uDay * uClear;
  // Translucent edges pick up low sunlight, while the thick bases stay in shade.
  col += sun * (1.0 - thick) * (glow + halo) * uClear * uDay;
  col = mix(uHorizon, col, smoothstep(0.02, 0.26, h));
  col += uFlash * vec3(0.75, 0.8, 0.95) * (0.35 + 0.65 * thick);
  alpha *= smoothstep(0.025, 0.13, h) * uOpacity;
  gl_FragColor = vec4(mix(sky, col, alpha), 1.0);
  #include <colorspace_fragment>
}
`;

interface WetMaterial {
  mat: THREE.MeshStandardMaterial;
  baseRoughness: number;
  baseColor: THREE.Color;
}

/**
 * Procedural weather: state machine with cross-faded parameters, camera-following precipitation,
 * a noise cloud dome, fog/sky/light modulation, lightning and wet asphalt.
 * Call update() after ZarzeczeWorld.update() so it composes with the day/night palette.
 */
export class WeatherSystem {
  public state: WeatherState = 'clear';

  // Continuous parameters (all interpolated, never snapped)
  public cloudCover = STATE_PARAMS.clear.cloudCover;
  public rainIntensity = 0;
  public snowIntensity = 0;
  public snowDepth = 0; // fractional ground coverage, never physical height
  public get snowOnGround(): boolean { return this.snowDepth > 0.35; }
  public fogDensity = 0;
  public windSpeed = STATE_PARAMS.clear.windSpeed;
  public stormLevel = 0;
  public wetness = 0;
  public readonly wind = new THREE.Vector2(); // m/s on world x / z
  public lightningFlash = 0;

  public onStateChange: ((state: WeatherState, message: string) => void) | null = null;
  public onLightning: ((intensity: number, thunderDelaySec: number) => void) | null = null;

  private scene: THREE.Scene;
  private from: WeatherParams = { ...STATE_PARAMS.clear };
  private to: WeatherParams = { ...STATE_PARAMS.clear };
  private blendT = 1;
  private blendDuration = 20;
  private holdTimer = 12 + Math.random() * 8; // first change comes quickly so the system is noticed
  private windAngle = (Math.random() - 0.5) * 1.2; // mostly from the west (Beskid Śląski)

  // Lightning: up to 3 flicker pulses per strike
  private lightningTimer = 8;
  private readonly pulseTime = [-99, -99, -99];
  private readonly pulseAmp = [0, 0, 0];
  private clockTime = 0;
  private flakeTime = 1; // integrated with the same capped dt as the wind and descent
  private manualCoverFrom: number | null = null;

  // Scene refs found at runtime (supports dual-cascade sun directional lights)
  private sunLights: THREE.DirectionalLight[] = [];
  private hemiLight: THREE.HemisphereLight | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private baseFogNear = 150;
  private baseFogFar = 620;
  private wetMaterials: WetMaterial[] = [];
  private lastAppliedWetness = -1;
  private readonly lakes: WetMaterial[] = [];

  // Rain
  private rainMesh: THREE.Mesh;
  private rainMat: THREE.ShaderMaterial;
  private rainGeo: THREE.BufferGeometry;
  private readonly rainOffset = new THREE.Vector3();
  private readonly rainVel = new THREE.Vector3();

  // Clouds
  private cloudMesh: THREE.Mesh;
  private cloudMat: THREE.ShaderMaterial;
  private readonly cloudOffset = new THREE.Vector2();

  // Scratch colours (no per-frame allocation)
  private readonly cGrey = new THREE.Color();
  private readonly cTmp = new THREE.Color();
  private readonly cOvercast = new THREE.Color(0x9aa3ad);
  private readonly cStorm = new THREE.Color(0x56606b);
  private readonly cMist = new THREE.Color(0xc8cfd5);
  private readonly cNightGrey = new THREE.Color(0x121821);
  private readonly cFlash = new THREE.Color(0xc7d2fe);
  private readonly cCloudDay = new THREE.Color(0xf4f6f9);
  private readonly cCloudSunset = new THREE.Color(0xffb486);
  private readonly cCloudNight = new THREE.Color(0x1a2130);
  private readonly cCloudStorm = new THREE.Color(0x3a424c);
  private readonly cRainDay = new THREE.Color(0xc4ccd6);
  private readonly cRainNight = new THREE.Color(0x4a5563);
  private readonly cWetAsphalt = new THREE.Color(0x5a5f66);
  private readonly cWaterRain = new THREE.Color(0x2c4f5e);

  constructor(scene: THREE.Scene, worldGroup: THREE.Object3D) {
    this.scene = scene;

    // ZarzeczeWorld adds its lights directly to the scene
    for (const child of scene.children) {
      if (child instanceof THREE.DirectionalLight) this.sunLights.push(child);
      else if (child instanceof THREE.HemisphereLight && !this.hemiLight) this.hemiLight = child;
      else if (child instanceof THREE.AmbientLight && !this.ambientLight) this.ambientLight = child;
    }
    if (scene.fog instanceof THREE.Fog) {
      this.baseFogNear = scene.fog.near;
      this.baseFogFar = scene.fog.far;
    }

    this.collectSurfaceMaterials(worldGroup);

    // Rain streak quads: 4 verts per drop, all sharing the drop's seed position
    this.rainGeo = new THREE.BufferGeometry();
    const seeds = new Float32Array(MAX_DROPS * 4 * 3);
    const corners = new Float32Array(MAX_DROPS * 4 * 2);
    const rands = new Float32Array(MAX_DROPS * 4);
    const index = new Uint16Array(MAX_DROPS * 6);
    const cornerPattern = [-1, 0, 1, 0, -1, 1, 1, 1];
    for (let i = 0; i < MAX_DROPS; i++) {
      const sx = Math.random();
      const sy = Math.random();
      const sz = Math.random();
      const r = Math.random();
      for (let v = 0; v < 4; v++) {
        const k = i * 4 + v;
        seeds[k * 3] = sx;
        seeds[k * 3 + 1] = sy;
        seeds[k * 3 + 2] = sz;
        corners[k * 2] = cornerPattern[v * 2];
        corners[k * 2 + 1] = cornerPattern[v * 2 + 1];
        rands[k] = r;
      }
      const b = i * 4;
      index.set([b, b + 1, b + 2, b + 2, b + 1, b + 3], i * 6);
    }
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(seeds, 3));
    this.rainGeo.setAttribute('aCorner', new THREE.BufferAttribute(corners, 2));
    this.rainGeo.setAttribute('aRand', new THREE.BufferAttribute(rands, 1));
    this.rainGeo.setIndex(new THREE.BufferAttribute(index, 1));
    this.rainGeo.setDrawRange(0, 0);

    this.rainMat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      uniforms: {
        uBox: { value: RAIN_BOX.clone() },
        uOffset: { value: new THREE.Vector3() },
        uVel: { value: new THREE.Vector3(0, -9, 0) },
        uFlakes: { value: 0 },
        uLength: { value: 0.06 },
        uWidth: { value: 0.011 },
        uColor: { value: new THREE.Color() },
        uOpacity: { value: 0.4 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.rainMesh = new THREE.Mesh(this.rainGeo, this.rainMat);
    this.rainMesh.name = 'precipitation';
    this.rainMesh.frustumCulled = false;
    this.rainMesh.renderOrder = 10; // after the lake water and other transparents
    this.rainMesh.visible = false;
    scene.add(this.rainMesh);

    // Cloud dome: upper hemisphere seen from inside
    this.cloudMat = new THREE.ShaderMaterial({
      vertexShader: CLOUD_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: {
        uLit: { value: new THREE.Color() },
        uDark: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uCover: { value: this.cloudCover },
        uDarkness: { value: 0 },
        uOpacity: { value: 0.95 },
        uFlash: { value: 0 },
        uOffset: { value: this.cloudOffset },
        uSun: { value: new THREE.Vector3() },
        uDay: { value: 1 },
        uGold: { value: 0 },
        uClear: { value: 1 },
      },
      depthWrite: false,
      depthTest: false,
      side: THREE.BackSide,
      toneMapped: false,
    });
    this.cloudMesh = new THREE.Mesh(
      new THREE.SphereGeometry(CLOUD_DOME_RADIUS, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      this.cloudMat
    );
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.renderOrder = -40; // behind the relief, including the sun and clouds
    scene.add(this.cloudMesh);

    this.wind.set(Math.cos(this.windAngle), Math.sin(this.windAngle)).multiplyScalar(this.windSpeed);
  }

  /** 1 when dry, 0.75 soaked, 0.62 on packed snow. */
  public get gripFactor(): number {
    return surfaceGrip(this.wetness, this.snowDepth);
  }

  /** Test helper: jump to the next state in a fixed order with a short cross-fade. */
  public cycleState(): WeatherState {
    const next = WEATHERS[(WEATHERS.indexOf(this.state) + 1) % WEATHERS.length];
    this.beginTransition(next, 0.8, 20);
    // Manual switches also set the road wetness right away instead of soaking in / drying out
    this.manualCoverFrom = this.snowDepth;
    this.wetness = STATE_PARAMS[next].rain > 0.05 ? Math.max(this.wetness, STATE_PARAMS[next].rain) : 0;
    return next;
  }

  /** Pause even a half-finished weather transition while the slope is in winter. */
  public enterWinter(): () => void {
    const { state, blendT, blendDuration, holdTimer, manualCoverFrom, snowDepth, wetness, lightningTimer } = this;
    const from = { ...this.from };
    const to = { ...this.to };
    this.state = 'snow';
    this.to = { ...STATE_PARAMS.snow };
    this.blendT = 1;
    this.holdTimer = Infinity;
    this.manualCoverFrom = null;
    this.snowDepth = 1;
    this.wetness = 0;
    this.pulseTime.fill(-99);
    this.updateParams(0, this.clockTime);
    return () => {
      Object.assign(this, { state, from, to, blendT, blendDuration, holdTimer, manualCoverFrom, snowDepth, wetness, lightningTimer });
      this.updateParams(0, this.clockTime);
    };
  }

  /** Debug: switch to a state at once and stay there (no automatic change afterwards). */
  public forceState(next: WeatherState): void {
    this.beginTransition(next, 0.01, Infinity);
    this.snowDepth = STATE_PARAMS[next].snow;
    this.wetness = STATE_PARAMS[next].rain > 0.05 ? STATE_PARAMS[next].rain : 0;
  }

  /**
   * Debug: start a timed transition the way the automatic weather does (`next` null: the
   * weighted pick for this hour), with a chosen blend and hold, so a test can run many in a row.
   */
  public debugTransition(next: WeatherState | null, blendSec: number, holdSec: number, hour: number): WeatherState {
    const state = next ?? this.pickNext(hour);
    this.beginTransition(state, Math.max(0.01, blendSec), holdSec);
    return state;
  }

  public update(dt: number, elapsed: number, camera: THREE.Camera, timeOfDayHours: number): void {
    this.clockTime = elapsed;
    this.updateStateMachine(dt, timeOfDayHours);
    this.updateParams(dt, elapsed);
    this.updateLightning(dt);

    // Same sun model as ZarzeczeWorld.update
    const sunY = Math.sin(((timeOfDayHours - 6) / 24) * Math.PI * 2);
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    // Valley mist thins out higher up the hillside
    const fogEff = this.fogDensity * (1 - 0.45 * THREE.MathUtils.smoothstep(camera.position.y, 20, 60));

    this.applySkyAndFog(dayFactor, fogEff);
    this.applyLights();
    this.applyClouds(dt, dayFactor, sunsetFactor, fogEff, timeOfDayHours);
    this.applyPrecipitation(dt, dayFactor);
    this.applyWetSurfaces();
  }

  private updateStateMachine(dt: number, hour: number): void {
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / this.blendDuration);
    }
    this.holdTimer -= dt;
    if (this.holdTimer <= 0 && this.blendT >= 1) {
      this.beginTransition(this.pickNext(hour), 10 + Math.random() * 6, 40 + Math.random() * 50);
    }
  }

  private pickNext(hour: number): WeatherState {
    const options = TRANSITIONS[this.state];
    const morning = hour >= 4 && hour < 10;
    const afternoon = hour >= 12 && hour < 20;
    let total = 0;
    const weights = options.map(([s, w]) => {
      let weight = w;
      if (s === 'fog') weight *= morning ? 3 : afternoon ? 0.3 : 1;
      total += weight;
      return weight;
    });
    let r = Math.random() * total;
    for (let i = 0; i < options.length; i++) {
      r -= weights[i];
      if (r <= 0) return options[i][0];
    }
    return options[options.length - 1][0];
  }

  private beginTransition(next: WeatherState, blendSec: number, holdSec: number): void {
    this.manualCoverFrom = null;
    this.from.cloudCover = this.cloudCover;
    this.from.snow = this.snowIntensity;
    this.from.rain = this.rainIntensity;
    this.from.fog = this.fogDensity;
    this.from.windSpeed = this.windSpeed;
    this.from.storm = this.stormLevel;
    Object.assign(this.to, STATE_PARAMS[next]);
    this.blendT = 0;
    this.blendDuration = blendSec;
    this.holdTimer = blendSec + holdSec;
    this.state = next;
    this.onStateChange?.(next, STATE_TOASTS[next]);
  }

  private updateParams(dt: number, elapsed: number): void {
    const t = this.blendT;
    const f = this.from;
    const to = this.to;
    // Clouds build before rain starts and linger after it stops
    const rainRising = to.rain > f.rain;
    const tCover = smooth(clamp01(rainRising ? t / 0.7 : (t - 0.3) / 0.7));
    const tRain = smooth(clamp01(rainRising ? (t - 0.35) / 0.65 : t / 0.65));
    const tAll = smooth(t);

    this.cloudCover = f.cloudCover + (to.cloudCover - f.cloudCover) * tCover;
    const tSnow = smooth(clamp01(to.snow > f.snow ? (t - 0.35) / 0.65 : t / 0.65));
    this.snowIntensity = f.snow + (to.snow - f.snow) * tSnow;
    this.rainIntensity = f.rain + (to.rain - f.rain) * tRain;
    this.stormLevel = f.storm + (to.storm - f.storm) * tRain;
    this.fogDensity = f.fog + (to.fog - f.fog) * tAll;
    this.windSpeed = f.windSpeed + (to.windSpeed - f.windSpeed) * tAll;

    // Slowly veering wind with gusts
    this.windAngle += Math.sin(elapsed * 0.031) * 0.012 * dt;
    const gust = 1 + 0.22 * Math.sin(elapsed * 0.73) * Math.sin(elapsed * 0.29 + 1.3);
    const speed = this.windSpeed * gust;
    this.wind.set(Math.cos(this.windAngle) * speed, Math.sin(this.windAngle) * speed);

    if (this.manualCoverFrom !== null) {
      // The weather button previews the complete state over its short crossfade.
      this.snowDepth = this.manualCoverFrom + (to.snow - this.manualCoverFrom) * tAll;
      if (t === 1) this.manualCoverFrom = null;
    } else if (this.snowIntensity || this.snowDepth) {
      // Natural showers settle over ~14 seconds. Thaw leaves a damp road.
      const melt = Math.min(this.snowDepth, dt * (1 - this.snowIntensity) * (1 + 4 * this.rainIntensity) / 45);
      this.snowDepth = clamp01(this.snowDepth + dt * this.snowIntensity / 14 - melt);
      this.wetness = Math.min(1, this.wetness + melt * 0.8);
    }
    snowCover.value = FEATURES.snow ? this.snowDepth : 0;

    // Roads soak in ~25 s of heavy rain and dry over a couple of minutes
    if (this.rainIntensity > 0.05) {
      this.wetness = Math.min(1, this.wetness + dt * this.rainIntensity * 0.04);
    } else {
      const dryRate = (1 + (1 - this.cloudCover) * 1.5) / 160;
      this.wetness = Math.max(0, this.wetness - dt * dryRate);
    }
  }

  private updateLightning(dt: number): void {
    const now = this.clockTime;
    if (this.stormLevel > 0.55) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        const strength = 0.55 + Math.random() * 0.45;
        // One main flash plus up to two weaker flickers
        this.pulseTime[0] = now;
        this.pulseAmp[0] = strength;
        this.pulseTime[1] = now + 0.09 + Math.random() * 0.08;
        this.pulseAmp[1] = Math.random() < 0.7 ? strength * 0.6 : 0;
        this.pulseTime[2] = now + 0.28 + Math.random() * 0.15;
        this.pulseAmp[2] = Math.random() < 0.35 ? strength * 0.4 : 0;
        this.onLightning?.(strength, 0.7 + Math.random() * 3.3);
        // At least ~6 s between strikes; more frequent the stronger the storm
        this.lightningTimer = 6 + (1 - this.stormLevel) * 14 + Math.random() * 12;
      }
    } else {
      this.lightningTimer = Math.max(this.lightningTimer, 4);
    }

    let flash = 0;
    for (let i = 0; i < 3; i++) {
      const age = now - this.pulseTime[i];
      if (age >= 0 && age < 1.2) {
        flash = Math.max(flash, this.pulseAmp[i] * Math.exp(-age * 11));
      }
    }
    this.lightningFlash = flash;
  }

  private applySkyAndFog(dayFactor: number, fogEff: number): void {
    // Weather grey for the current light level
    const stormMix = clamp01(this.rainIntensity * 0.9 + this.stormLevel * 0.3);
    this.cGrey.copy(this.cOvercast).lerp(this.cStorm, stormMix);
    this.cGrey.lerp(this.cMist, clamp01(fogEff - this.rainIntensity * 0.5));
    this.cTmp.copy(this.cNightGrey).lerp(this.cGrey, dayFactor);
    this.cGrey.copy(this.cTmp);

    const greyAmount = clamp01(
      Math.max(
        THREE.MathUtils.smoothstep(this.cloudCover, 0.25, 1) * 0.75,
        fogEff * 0.9,
        this.rainIntensity * 0.85
      )
    );

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.lerp(this.cGrey, greyAmount);
      if (this.lightningFlash > 0) this.scene.background.lerp(this.cFlash, this.lightningFlash * 0.35);
    }

    const fog = this.scene.fog;
    if (fog instanceof THREE.Fog) {
      fog.color.lerp(this.cGrey, greyAmount);
      if (this.lightningFlash > 0) fog.color.lerp(this.cFlash, this.lightningFlash * 0.2);

      let near = this.baseFogNear * (1 - 0.3 * this.cloudCover);
      let far = this.baseFogFar * (1 - 0.15 * this.cloudCover);
      near += (28 - near) * this.rainIntensity;
      far += (240 - far) * this.rainIntensity;
      near += (3 - near) * fogEff;
      far += (100 - far) * fogEff;
      fog.near = near;
      fog.far = far;
    }
  }

  private applyLights(): void {
    const overcast = THREE.MathUtils.smoothstep(this.cloudCover, 0.3, 1);
    const sunMul = (1 - 0.82 * overcast) * (1 - 0.5 * this.fogDensity);

    for (const sun of this.sunLights) {
      sun.intensity *= sunMul;
      sun.shadow.intensity = clamp01(0.15 + 0.85 * sunMul);
    }
    if (this.hemiLight) {
      // Diffuse sky light partially replaces the sun under cloud
      this.hemiLight.intensity *= 1 + 0.15 * overcast - 0.28 * this.rainIntensity;
      this.hemiLight.intensity += this.lightningFlash * 2.2;
    }
    if (this.ambientLight) {
      this.ambientLight.intensity *= 1 + 0.25 * overcast;
      this.ambientLight.intensity += this.lightningFlash * 0.8;
    }
  }

  private applyClouds(dt: number, dayFactor: number, sunsetFactor: number, fogEff: number, hour: number): void {
    // Drift with the wind (UV units per metre of wind travel)
    this.cloudOffset.x += this.wind.x * dt * 0.0035;
    this.cloudOffset.y += this.wind.y * dt * 0.0035;
    if (Math.abs(this.cloudOffset.x) > 200) this.cloudOffset.x = 0;
    if (Math.abs(this.cloudOffset.y) > 200) this.cloudOffset.y = 0;

    const u = this.cloudMat.uniforms;
    const lit = u.uLit.value as THREE.Color;
    const dark = u.uDark.value as THREE.Color;
    const stormy = clamp01(this.rainIntensity * 0.8 + this.stormLevel * 0.3);

    lit.copy(this.cCloudDay).lerp(this.cCloudSunset, sunsetFactor * 0.55);
    lit.lerp(this.cCloudStorm, stormy * 0.55);
    lit.lerp(this.cCloudNight, 1 - dayFactor);
    dark.copy(lit).multiplyScalar(0.62 - 0.22 * stormy);

    (u.uHorizon.value as THREE.Color).copy(
      this.scene.fog instanceof THREE.Fog ? this.scene.fog.color : this.cGrey
    );
    const angle = (hour - 6) * Math.PI / 12;
    const sunY = Math.sin(angle);
    (u.uSun.value as THREE.Vector3).set(Math.cos(angle), sunY, sunSouth(sunY)).normalize();
    u.uDay.value = dayFactor;
    u.uGold.value = sunsetFactor;
    u.uClear.value = (1 - THREE.MathUtils.smoothstep(this.cloudCover, 0.45, 0.93)) *
      (1 - THREE.MathUtils.smoothstep(fogEff, 0.05, 0.65));
    u.uCover.value = this.cloudCover;
    u.uDarkness.value = clamp01(this.cloudCover * 0.5 + this.rainIntensity * 0.6);
    u.uOpacity.value = 0.95 * (1 - 0.7 * fogEff);
    u.uFlash.value = this.lightningFlash;
  }

  private applyPrecipitation(dt: number, dayFactor: number): void {
    const rain = this.rainIntensity;
    const flakes = this.snowIntensity > rain && this.snowIntensity > 0.001;
    const enabled = flakes ? FEATURES.snow : FEATURES.rain;
    const count = enabled ? Math.floor(MAX_DROPS * (flakes ? this.snowIntensity * 0.85 : clamp01(rain * 1.1))) : 0;
    this.rainMesh.visible = count > 0;
    if (!this.rainMesh.visible) return;

    const fall = 8 + 3 * rain;
    if (flakes) this.rainVel.set(this.wind.x * 0.45, -1.55, this.wind.y * 0.45);
    else this.rainVel.set(this.wind.x * 0.9, -fall, this.wind.y * 0.9);
    this.rainOffset.addScaledVector(this.rainVel, dt);
    this.rainOffset.x = ((this.rainOffset.x % RAIN_BOX.x) + RAIN_BOX.x) % RAIN_BOX.x;
    this.rainOffset.y = ((this.rainOffset.y % RAIN_BOX.y) + RAIN_BOX.y) % RAIN_BOX.y;
    this.rainOffset.z = ((this.rainOffset.z % RAIN_BOX.z) + RAIN_BOX.z) % RAIN_BOX.z;

    this.rainGeo.setDrawRange(0, count * 6);
    const u = this.rainMat.uniforms;
    (u.uOffset.value as THREE.Vector3).copy(this.rainOffset);
    (u.uVel.value as THREE.Vector3).copy(this.rainVel);
    const color = u.uColor.value as THREE.Color;
    if (flakes) this.flakeTime += dt;
    u.uFlakes.value = flakes ? this.flakeTime : 0;
    if (flakes) {
      color.setRGB(0.84, 0.92, 1).multiplyScalar(0.28 + 0.72 * dayFactor);
      u.uOpacity.value = 0.94;
      return;
    }
    color.copy(this.cRainNight).lerp(this.cRainDay, dayFactor);
    if (this.lightningFlash > 0) color.lerp(this.cFlash, Math.min(1, this.lightningFlash));
    u.uOpacity.value = 0.22 + 0.3 * rain;
    u.uWidth.value = 0.008 + 0.006 * rain;
  }

  /** Finds asphalt (and both lakes) once; does nothing if the road materials can't be identified. */
  private collectSurfaceMaterials(root: THREE.Object3D): void {
    const seen = new Set<THREE.Material>();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats: THREE.Material[] = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!(m instanceof THREE.MeshStandardMaterial) || seen.has(m)) continue;
        seen.add(m);

        // RoadBuilder asphalt: procedural map + bump + roughness maps, non-metallic, opaque
        if (m.userData.proceduralAsphalt) continue; // shared wetness uniform, even for later chunks
        const named = /asphalt|asfalt|road/i.test(m.name);
        const looksAsphalt =
          m.map !== null && m.bumpMap !== null && m.roughnessMap !== null && m.metalness < 0.2;
        if (!m.transparent && (named || looksAsphalt)) {
          this.wetMaterials.push({ mat: m, baseRoughness: m.roughness, baseColor: m.color.clone() });
          continue;
        }

        if (m.userData.lakeSurface) {
          this.lakes.push({ mat: m, baseRoughness: m.roughness, baseColor: m.color.clone() });
        }
      }
    });
  }

  private applyWetSurfaces(): void {
    const w = this.wetness;
    asphaltWetness.value = w;
    if (Math.abs(w - this.lastAppliedWetness) > 0.002) {
      this.lastAppliedWetness = w;
      for (const wm of this.wetMaterials) {
        wm.mat.roughness = wm.baseRoughness * (1 - 0.62 * w);
        wm.mat.color.copy(wm.baseColor).lerp(this.cWetAsphalt, 0.55 * w);
      }
    }

    for (const lake of this.lakes) {
      // Rain-roughened, greyer lake under heavy cloud
      const m = lake.mat;
      const k = clamp01(this.cloudCover * 0.35 + this.rainIntensity * 0.55);
      m.color.copy(lake.baseColor).lerp(this.cWaterRain, k);
      m.roughness = lake.baseRoughness + (0.6 - lake.baseRoughness) * this.rainIntensity;
    }
  }
}
