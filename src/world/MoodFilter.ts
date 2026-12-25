import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { QUALITY } from '../quality';

/** The weather values the grade reacts to (WeatherSystem satisfies this). */
export interface MoodInputs {
  cloudCover: number;
  rainIntensity: number;
  fogDensity: number;
  stormLevel: number;
  lightningFlash: number;
}

/** One film look. Colours are in display space; tints are small offsets / multipliers. */
interface Look {
  exposure: number;
  saturation: number;
  contrast: number; // 0 = none, 1 = full S-curve
  fade: number; // lifted, milky blacks
  vignette: number;
  bloom: number; // highlight glow strength
  shadowTint: [number, number, number]; // added in the shadows
  highlightTint: [number, number, number]; // multiplied in the highlights
}

const LOOKS: Record<'day' | 'sunset' | 'night' | 'overcast' | 'rain' | 'storm' | 'fog', Look> = {
  // Sun-bleached film stock: restrained colour, warm highlights, soft teal shadows
  day: {
    exposure: 1.0,
    saturation: 0.99,
    contrast: 0.37,
    fade: 0.022,
    vignette: 0.09,
    bloom: 0.16,
    shadowTint: [-0.018, 0.014, 0.036],
    highlightTint: [1.035, 1.005, 0.963],
  },
  // Golden hour, classic teal-and-orange: amber light over deep teal shadows
  sunset: {
    exposure: 1.02,
    saturation: 1.08,
    contrast: 0.44,
    fade: 0.02,
    vignette: 0.20,
    bloom: 0.32,
    shadowTint: [-0.014, 0.012, 0.03],
    highlightTint: [1.075, 0.98, 0.88],
  },
  // Day-for-night: cyan-blue, low colour, glowing lamps, soft falloff
  night: {
    exposure: 1.09,
    saturation: 0.82,
    contrast: 0.32,
    fade: 0.012,
    vignette: 0.23,
    bloom: 0.48,
    shadowTint: [-0.012, 0.008, 0.04],
    highlightTint: [0.9, 0.98, 1.08],
  },
  // Bleach bypass: silvery, contrasty, colour drained
  overcast: {
    exposure: 0.99,
    saturation: 0.66,
    contrast: 0.4,
    fade: 0.03,
    vignette: 0.18,
    bloom: 0.14,
    shadowTint: [-0.004, 0.004, 0.012],
    highlightTint: [0.98, 1.0, 1.02],
  },
  // Cold green-cyan thriller grade with soft glow on wet highlights
  rain: {
    exposure: 0.97,
    saturation: 0.58,
    contrast: 0.44,
    fade: 0.028,
    vignette: 0.2,
    bloom: 0.3,
    shadowTint: [-0.014, 0.012, 0.02],
    highlightTint: [0.95, 1.0, 0.98],
  },
  // Near-monochrome steel blue, crushed blacks, subdued edges
  storm: {
    exposure: 0.92,
    saturation: 0.42,
    contrast: 0.58,
    fade: 0.018,
    vignette: 0.28,
    bloom: 0.36,
    shadowTint: [-0.02, 0.004, 0.034],
    highlightTint: [0.88, 0.97, 1.05],
  },
  // Diffused morning mist: milky blacks, almost no contrast, strong bloom
  fog: {
    exposure: 1.03,
    saturation: 0.5,
    contrast: 0.06,
    fade: 0.1,
    vignette: 0.2,
    bloom: 0.55,
    shadowTint: [0.006, 0.008, 0.012],
    highlightTint: [1.02, 1.01, 0.98],
  },
};

const GRADE_SHADER = {
  defines: { VEIL_TAPS: QUALITY.veilTaps },
  uniforms: {
    // The frosted-glass veil over a map jump (0 = none): blur, colour drained, fog colour
    uVeil: { value: 0 },
    uVeilColor: { value: new THREE.Vector3(0.6, 0.7, 0.8) },
    // How much the frost lifts a dark frame (0 by day, 1 at night: see MoodFilter.setVeil)
    uVeilLift: { value: 0 },
    uAspect: { value: 16 / 9 },
    uBloom: { value: null as THREE.Texture | null },
    tDiffuse: { value: null as THREE.Texture | null },
    uExposure: { value: 1 },
    uSaturation: { value: 1 },
    uContrast: { value: 0 },
    uFade: { value: 0 },
    uVignette: { value: 0 },
    uShadowTint: { value: new THREE.Vector3() },
    uHighlightTint: { value: new THREE.Vector3(1, 1, 1) },
    uGrain: { value: 0.012 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D uBloom;
    uniform float uExposure;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uFade;
    uniform float uVignette;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uGrain;
    uniform float uTime;
    uniform float uVeil;
    uniform vec3 uVeilColor;
    uniform float uVeilLift;
    uniform float uAspect;
    varying vec2 vUv;

    float hash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }

    // Fuse UnrealBloom's SRC_ALPHA + ONE blend, OutputPass and the grade.
    // Tone-map each frost tap separately so lamps cannot blow out a map jump.
    vec3 displayAt(vec2 uv) {
      vec4 glow = texture2D(uBloom, uv);
      vec3 hdr = texture2D(tDiffuse, uv).rgb + glow.rgb * glow.a;
      #ifdef TONE_MAPPING
        hdr = toneMapping(hdr);
      #endif
      return linearToOutputTexel(vec4(hdr, 1.0)).rgb;
    }

    void main() {
      vec3 c;
      if (uVeil > 0.002) {
        // Frosted glass: a disc of taps on a golden-angle spiral, turned per pixel (the
        // noise reads as frost, never as banding), wider as the veil thickens
        float ang = hash(gl_FragCoord.xy * 0.73 + 11.0) * 6.2831853;
        vec2 rad = vec2(0.034 / uAspect, 0.034) * uVeil;
        vec3 acc = displayAt(vUv);
        for (int i = 0; i < VEIL_TAPS; i++) {
          float fi = float(i) + 0.5;
          float a = ang + fi * 2.39996323;
          vec2 o = vec2(cos(a), sin(a)) * sqrt(fi / float(VEIL_TAPS)) * rad;
          acc += displayAt(clamp(vUv + o, vec2(0.001), vec2(0.999)));
        }
        c = acc / float(VEIL_TAPS + 1);
      } else {
        c = displayAt(vUv);
      }
      c *= uExposure;
      float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));

      // Split toning: coloured shadows, tinted highlights
      c += uShadowTint * (1.0 - smoothstep(0.0, 0.55, luma));
      c *= mix(vec3(1.0), uHighlightTint, smoothstep(0.3, 0.95, luma));

      // Saturation, with a little extra protection for already vivid colours
      luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
      float sat = uSaturation > 1.0 ? mix(uSaturation, 1.0, chroma) : uSaturation;
      c = mix(vec3(luma), c, sat);

      // Filmic S-curve contrast
      c = clamp(c, 0.0, 1.0);
      c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);

      // Faded blacks
      c = c * (1.0 - uFade) + uFade * vec3(0.52, 0.55, 0.6);

      // Vignette
      vec2 d = vUv - 0.5;
      float v = smoothstep(0.25, 0.95, dot(d, d) * 2.2);
      c *= 1.0 - uVignette * v;

      // Fine animated grain, strongest in the midtones
      float g = hash(gl_FragCoord.xy + fract(uTime) * 517.0) - 0.5;
      c += g * uGrain * (1.0 - abs(luma - 0.45) * 1.2);

      if (uVeil > 0.002) {
        // Frosted glass scatters what light there is into the darks: in a dark frame the
        // tones are opened up (a gamma lift; nothing for a day frame), then drained of
        // colour and misted towards the frost's colour
        c = pow(max(c, vec3(0.0)), vec3(1.0 / (1.0 + 1.1 * uVeilLift * uVeil)));
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(c, vec3(l), 0.45 * uVeil);
        c = mix(c, uVeilColor, 0.32 * uVeil);
      }

      gl_FragColor = vec4(c, 1.0);
    }
  `,
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The darkest the jump's frost gets (sRGB luma), and the cool mist a darker fog is blended to. */
const VEIL_FLOOR_LUMA = 0.36;
const VEIL_MIST = new THREE.Color(0.31, 0.36, 0.42); // sRGB, luma ≈ 0.36
/** Fog luma (sRGB) where the frost starts lifting a dark frame, and where it lifts it fully. */
const VEIL_LIFT_FROM = 0.4;
const VEIL_LIFT_FULL = 0.12;

/**
 * Cinematic film look as a post-process: scene -> highlight bloom -> tone mapping/sRGB -> grade.
 * Each weather has its own grade (colour is held back, not boosted).
 * The look is blended continuously from time of day and the weather parameters.
 */
export class MoodFilter {
  /** Linear HDR scene and the target used by shader warm-up. */
  public readonly sceneTarget: THREE.WebGLRenderTarget;
  private readonly horizontal = new THREE.Vector2(1, 0);
  private readonly vertical = new THREE.Vector2(0, 1);
  private gradePass: ShaderPass;
  private bloomPass: UnrealBloomPass;
  private readonly current: Look = structuredClone(LOOKS.day);
  private readonly target: Look = structuredClone(LOOKS.day);
  private initialised = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly camera: THREE.Camera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.sceneTarget = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: QUALITY.msaaSamples,
      resolveDepthBuffer: false, // only colour is sampled after the scene
    });
    // Selective HDR bloom: high threshold keeps daylight walls/sky clean while emissive
    // headlights, Skyline tail-light rings, streetlamps & illuminated signs softly glow.
    // It runs at half internal resolution (a quarter on the mobile tier): bloom is a wide
    // multi-mip blur whose very first mip is already half size, and the composite samples
    // it bilinearly anyway, so the extra detail would be lost in the glow — at half res
    // that whole chain costs a quarter of the fill rate.
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(4, Math.round(size.x * QUALITY.bloomScale)), Math.max(4, Math.round(size.y * QUALITY.bloomScale))),
      0.16, 0.55, 1.12
    );
    // Each bloom mip is cleared and filled by a single fullscreen triangle.
    const { renderTargetBright, renderTargetsHorizontal, renderTargetsVertical } = this.bloomPass;
    for (const mip of [renderTargetBright, ...renderTargetsHorizontal, ...renderTargetsVertical]) {
      mip.depthBuffer = false;
    }
    // three cuts each mip's Gaussian off at one sigma, where it still has 60 % of its peak: run
    // across and then down, that is a box, and every lamp at night wore a square halo. A sigma
    // of 0.42 of the kernel fades to nearly nothing at its edge, for the same samples.
    for (const { uniforms } of this.bloomPass.separableBlurMaterials) {
      const n = uniforms.gaussianCoefficients.value.length;
      uniforms.gaussianCoefficients.value = Array.from({ length: n }, (_, i) => Math.exp((-0.5 * i * i) / (0.42 * n) ** 2));
    }
    this.gradePass = new ShaderPass(GRADE_SHADER);
    this.gradePass.uniforms.uAspect.value = size.x / Math.max(1, size.y);
    this.gradePass.uniforms.uBloom.value = renderTargetsHorizontal[0].texture;
    this.gradePass.renderToScreen = true;
    this.gradePass.material.depthTest = this.gradePass.material.depthWrite = false;
  }

  /**
   * The veil over a map jump: 0 = clear, 1 = fully frosted. The frost takes the hue of `color`
   * (the fog's, so it follows the hour and the weather), but never goes darker than a pale,
   * cool mist: at night the fog is near black, and tinting towards it would turn the frosted
   * frame black. A dark frame is lifted instead (uVeilLift), as frosted glass lit from behind
   * glows; a day frame keeps the fog's own colour and is not lifted, so it never flashes white.
   */
  public setVeil(amount: number, color: THREE.Color): void {
    const u = this.gradePass.uniforms;
    u.uVeil.value = amount;
    const c = this.veilColor.copy(color).convertLinearToSRGB();
    const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    // Below the floor, the colour is blended towards a cool mist of the floor's brightness
    const toFloor = clamp01((VEIL_FLOOR_LUMA - luma) / VEIL_FLOOR_LUMA);
    c.lerp(VEIL_MIST, toFloor);
    (u.uVeilColor.value as THREE.Vector3).set(c.r, c.g, c.b);
    u.uVeilLift.value = clamp01((VEIL_LIFT_FROM - luma) / (VEIL_LIFT_FROM - VEIL_LIFT_FULL));
  }

  /** The frost's colour and lift as last set (sRGB), for the debug API. */
  public get veilTint(): { color: [number, number, number]; lift: number } {
    const u = this.gradePass.uniforms;
    const v = u.uVeilColor.value as THREE.Vector3;
    return { color: [v.x, v.y, v.z], lift: u.uVeilLift.value as number };
  }

  public get veil(): number {
    return this.gradePass.uniforms.uVeil.value as number;
  }

  private readonly veilColor = new THREE.Color();

  public setSize(width: number, height: number, pixelRatio: number): void {
    this.gradePass.uniforms.uAspect.value = width / Math.max(1, height);
    this.sceneTarget.setSize(Math.floor(width * pixelRatio), Math.floor(height * pixelRatio));
    this.bloomPass.setSize(
      Math.max(4, Math.round(width * pixelRatio * QUALITY.bloomScale)),
      Math.max(4, Math.round(height * pixelRatio * QUALITY.bloomScale))
    );
  }

  private mixInto(look: Look, t: number): void {
    if (t <= 0) return;
    const o = this.target;
    o.exposure = lerp(o.exposure, look.exposure, t);
    o.saturation = lerp(o.saturation, look.saturation, t);
    o.contrast = lerp(o.contrast, look.contrast, t);
    o.fade = lerp(o.fade, look.fade, t);
    o.vignette = lerp(o.vignette, look.vignette, t);
    o.bloom = lerp(o.bloom, look.bloom, t);
    for (let i = 0; i < 3; i++) {
      o.shadowTint[i] = lerp(o.shadowTint[i], look.shadowTint[i], t);
      o.highlightTint[i] = lerp(o.highlightTint[i], look.highlightTint[i], t);
    }
  }

  public update(dt: number, elapsed: number, timeOfDayHours: number, weather: MoodInputs): void {
    // Same sun model as ZarzeczeWorld.update
    const sunY = Math.sin(((timeOfDayHours - 6) / 24) * Math.PI * 2);
    const dayFactor = THREE.MathUtils.clamp((sunY + 0.12) / 0.55, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunY - 0.12) / 0.28, 0, 1);

    // Time of day first, then weather on top (weather mutes the golden hour)
    const t = this.target;
    const d = LOOKS.day;
    t.exposure = d.exposure;
    t.saturation = d.saturation;
    t.contrast = d.contrast;
    t.fade = d.fade;
    t.vignette = d.vignette;
    t.bloom = d.bloom;
    for (let i = 0; i < 3; i++) {
      t.shadowTint[i] = d.shadowTint[i];
      t.highlightTint[i] = d.highlightTint[i];
    }
    this.mixInto(LOOKS.night, 1 - dayFactor);
    const overcast = THREE.MathUtils.smoothstep(weather.cloudCover, 0.3, 0.95);
    this.mixInto(LOOKS.sunset, sunsetFactor * (1 - 0.7 * overcast));
    this.mixInto(LOOKS.overcast, overcast * 0.85);
    this.mixInto(LOOKS.rain, clamp01(weather.rainIntensity * 1.6));
    this.mixInto(LOOKS.storm, clamp01(weather.stormLevel));
    this.mixInto(LOOKS.fog, clamp01(weather.fogDensity - weather.rainIntensity * 0.6));

    // Ease toward the target so the grade never pops, even on instant weather switches
    const k = this.initialised ? Math.min(1, dt * 2.5) : 1;
    this.initialised = true;
    const c = this.current;
    c.exposure = lerp(c.exposure, t.exposure, k);
    c.saturation = lerp(c.saturation, t.saturation, k);
    c.contrast = lerp(c.contrast, t.contrast, k);
    c.fade = lerp(c.fade, t.fade, k);
    c.vignette = lerp(c.vignette, t.vignette, k);
    c.bloom = lerp(c.bloom, t.bloom, k);
    for (let i = 0; i < 3; i++) {
      c.shadowTint[i] = lerp(c.shadowTint[i], t.shadowTint[i], k);
      c.highlightTint[i] = lerp(c.highlightTint[i], t.highlightTint[i], k);
    }

    const u = this.gradePass.uniforms;
    u.uExposure.value = c.exposure + weather.lightningFlash * 0.22;
    u.uSaturation.value = c.saturation;
    u.uContrast.value = c.contrast;
    u.uFade.value = c.fade;
    u.uVignette.value = c.vignette;
    (u.uShadowTint.value as THREE.Vector3).fromArray(c.shadowTint);
    (u.uHighlightTint.value as THREE.Vector3).fromArray(c.highlightTint);
    u.uTime.value = elapsed;
    // Selective bloom adapts from crisp daytime threshold (1.16) to rich dusk/night glow (0.88)
    const nightWeight = 1 - dayFactor;
    this.bloomPass.threshold = lerp(1.16, 0.88, nightWeight);
    this.bloomPass.radius = lerp(0.45, 0.68, nightWeight);
    this.bloomPass.strength = c.bloom + weather.lightningFlash * 0.5;
  }

  // Use three's bloom materials and mip chain, stopping before its full-resolution
  // additive draw. Writing back to the MSAA scene would force another colour resolve.
  private drawBloom(): void {
    const b = this.bloomPass;
    const quad = b.fsQuad;
    quad.material = b.materialHighPassFilter;
    b.materialHighPassFilter.uniforms.tDiffuse.value = this.sceneTarget.texture;
    b.materialHighPassFilter.uniforms.luminosityThreshold.value = b.threshold;
    this.renderer.setRenderTarget(b.renderTargetBright);
    quad.render(this.renderer);

    let input = b.renderTargetBright;
    for (let i = 0; i < b.nMips; i++) {
      const blur = b.separableBlurMaterials[i];
      quad.material = blur;
      blur.uniforms.colorTexture.value = input.texture;
      blur.uniforms.direction.value = this.horizontal;
      this.renderer.setRenderTarget(b.renderTargetsHorizontal[i]);
      quad.render(this.renderer);
      blur.uniforms.colorTexture.value = b.renderTargetsHorizontal[i].texture;
      blur.uniforms.direction.value = this.vertical;
      input = b.renderTargetsVertical[i];
      this.renderer.setRenderTarget(input);
      quad.render(this.renderer);
    }
    quad.material = b.compositeMaterial;
    b.compositeMaterial.uniforms.bloomStrength.value = b.strength;
    b.compositeMaterial.uniforms.bloomRadius.value = b.radius;
    this.renderer.setRenderTarget(b.renderTargetsHorizontal[0]);
    quad.render(this.renderer);
  }

  public render(): void {
    const r = this.renderer;
    const previous = r.getRenderTarget();
    try {
      r.setRenderTarget(this.sceneTarget);
      r.render(this.scene, this.camera);
      this.drawBloom();
      // The write buffer is unused when rendering directly to the screen.
      this.gradePass.render(r, this.sceneTarget, this.sceneTarget, 0, false);
    } finally {
      r.setRenderTarget(previous);
    }
  }
}
