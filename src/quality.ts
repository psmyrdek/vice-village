import * as THREE from 'three';

/**
 * Render quality tier, picked once at boot (render targets, shadow maps and shader variants
 * are built from it). Phones and tablets get the `mobile` tier: the same world and the same
 * look, drawn with less work per frame. Game rules never read this: what exists, what is
 * solid and how things move is identical on every tier.
 */
export interface QualityTier {
  readonly name: 'desktop' | 'mobile';
  /** Upper and lower limit of the canvas pixel ratio; the frame-rate governor moves between them. */
  readonly maxPixelRatio: number;
  readonly minPixelRatio: number;
  /** MSAA samples of the scene render target. */
  readonly msaaSamples: number;
  readonly shadowMapType: THREE.ShadowMapType;
  readonly nearShadowMapSize: number;
  readonly farShadowMapSize: number;
  /** The far shadow cascade is redrawn every n-th frame (1 = every frame). */
  readonly farShadowInterval: number;
  /** Bloom chain resolution as a fraction of the frame. */
  readonly bloomScale: number;
  /** Traffic cars farther than this cast no shadow (m). */
  readonly trafficShadowDistance: number;
  /** Rear-view mirror render target size (interior camera). */
  readonly mirrorSize: readonly [number, number];
  /** Streaming work per frame in play (StreamScheduler, ms); doubled while something in fog reach waits. */
  readonly streamBudgetMs: number;
  /** Streaming work per frame while a map jump masks the view (nothing else is drawn then). */
  readonly maskBudgetMs: number;
  /** Taps of the frosted-glass blur that masks a map jump (MoodFilter). */
  readonly veilTaps: number;
}

const DESKTOP: QualityTier = {
  name: 'desktop',
  maxPixelRatio: 2,
  // A Retina or 4K window is four times the pixels of a plain one: more than many laptops can
  // shade 60 times a second. At 1x (no such screen) the governor has nothing to give away.
  minPixelRatio: 1,
  msaaSamples: 4,
  shadowMapType: THREE.PCFSoftShadowMap,
  nearShadowMapSize: 2048,
  farShadowMapSize: 2048,
  farShadowInterval: 1,
  bloomScale: 0.5,
  trafficShadowDistance: 260,
  mirrorSize: [1024, 256],
  streamBudgetMs: 4,
  maskBudgetMs: 28,
  veilTaps: 24,
};

const MOBILE: QualityTier = {
  name: 'mobile',
  maxPixelRatio: 1.5,
  minPixelRatio: 0.85,
  msaaSamples: 2,
  shadowMapType: THREE.PCFShadowMap, // with the 4-tap filter installed below
  // Same texel size as desktop (4.5 cm): with the 4-tap filter a 1024 px map left the
  // shadow of the player's own car with a stair-stepped edge. A larger map costs depth-only
  // fill in the shadow pass, not texture reads per lit pixel, which is what a phone is short of.
  nearShadowMapSize: 2048,
  farShadowMapSize: 1024,
  farShadowInterval: 4,
  bloomScale: 0.25,
  trafficShadowDistance: 120,
  mirrorSize: [512, 128],
  streamBudgetMs: 3,
  maskBudgetMs: 40,
  veilTaps: 12,
};

// Limit the extra HDR + MSAA allocation to phone-sized displays. The screen
// area is stable across Safari toolbar changes and rotating the phone.
const PHONE: QualityTier = { ...MOBILE, maxPixelRatio: 2, minPixelRatio: 1.35 };

export function mobileBuffers(width: number, height: number, lean: boolean): QualityTier {
  if (lean) return LEAN;
  return width > 0 && height > 0 && width * height <= 450_000 ? PHONE : MOBILE;
}

/**
 * A phone with little memory to spare: one whose system has just taken the game's graphics away
 * (noteGraphicsLost()), or a browser inside another app (Messenger, Instagram...), which gets much
 * less than the phone's own. The big buffers shrink; the world stays the same.
 */
const LEAN: QualityTier = { ...MOBILE, maxPixelRatio: 1.1, minPixelRatio: 0.75, nearShadowMapSize: 1024, farShadowMapSize: 512, mirrorSize: [256, 64] };
const LEAN_KEY = 'vv-lean';
const LEAN_DURATION = 24 * 60 * 60 * 1000;

/** The system took the graphics away: from the next start this phone gets the lighter buffers. */
export function noteGraphicsLost(): void {
  try {
    window.localStorage.setItem(LEAN_KEY, String(Date.now()));
  } catch {
    // no storage: the next start is as the last one
  }
}

function isShortOfMemory(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (/FBAN|FBAV|FB_IAB|Messenger|Instagram|TikTok|musical_ly|Snapchat|LinkedInApp/i.test(navigator.userAgent)) return true;
  try {
    const lost = Number(window.localStorage.getItem(LEAN_KEY));
    // Older builds stored '1' permanently, even after a single context loss.
    return lost > 0 && Date.now() - lost < LEAN_DURATION;
  } catch {
    return false;
  }
}

function isHandheld(): boolean {
  if (typeof navigator === 'undefined' || typeof matchMedia === 'undefined') return false;
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; the touch points give it away
  const iPad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const phoneUa = /iPhone|iPad|iPod|Android/i.test(ua);
  const touchOnly = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  return iPad || phoneUa || touchOnly;
}

/** Debug only (dev server, or a build opened with ?debug): `?tier=mobile|desktop` forces a tier. */
function forcedTier(): QualityTier | null {
  if (typeof location === 'undefined') return null;
  const q = new URLSearchParams(location.search);
  const debug = !!(import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV || q.has('debug');
  const tier = debug ? q.get('tier') : null;
  return tier === 'mobile' ? mobileBuffers(window.screen.width, window.screen.height, false) : tier === 'desktop' ? DESKTOP : null;
}

export const QUALITY: QualityTier = forcedTier() ?? (isHandheld()
  ? mobileBuffers(window.screen.width, window.screen.height, isShortOfMemory())
  : DESKTOP);
/** The lighter phone buffers are in use (reported with a lost context, to see whether they are enough). */
export const QUALITY_LEAN = QUALITY === LEAN;

/**
 * three's PCFShadowMap reads the shadow map 17 times per light for every lit pixel
 * (PCFSoftShadowMap: 36 times). With two shadow cascades that is the single most expensive
 * thing in the frame on a phone GPU. The mobile tier swaps it for a 4-tap bilinear filter:
 * edges one shadow texel soft, a quarter of the texture reads.
 */
export function installMobileShadowFilter(): void {
  if (QUALITY.name !== 'mobile') return;
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const start = chunk.indexOf('#if defined( SHADOWMAP_TYPE_PCF )');
  const end = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )');
  if (start < 0 || end < start) {
    console.warn('quality: three.js shadow chunk changed, keeping the stock PCF filter');
    return;
  }
  const cheap = /* glsl */ `#if defined( SHADOWMAP_TYPE_PCF )

			vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
			vec2 st = shadowCoord.xy * shadowMapSize - 0.5;
			vec2 f = fract( st );
			vec2 uv = ( floor( st ) + 0.5 ) * texelSize;
			shadow = mix(
				mix( texture2DCompare( shadowMap, uv, shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + vec2( texelSize.x, 0.0 ), shadowCoord.z ), f.x ),
				mix( texture2DCompare( shadowMap, uv + vec2( 0.0, texelSize.y ), shadowCoord.z ),
					 texture2DCompare( shadowMap, uv + texelSize, shadowCoord.z ), f.x ),
				f.y );

		`;
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, start) + cheap + chunk.slice(end);
}

/**
 * Holds the frame rate by moving the canvas pixel ratio between the tier's limits: the
 * number of shaded pixels is the one cost that scales smoothly on a fill-rate-bound phone.
 * Feed it every frame's real duration; it answers with a new pixel ratio when one is due.
 */
export class ResolutionGovernor {
  private ratio: number;
  private readonly phone: boolean;
  private readonly max: number;
  private readonly min: number;
  private sum = 0;
  private frames = 0;
  private at30 = 0;
  private goodWindows = 0;
  private badWindows = 0;
  private sinceRaise = 1000;
  private ceiling: number;
  /** Frame budget in ms. 60 Hz until the display proves to be capped at 30 (iOS Low Power Mode). */
  private budget = 1000 / 60;
  private beforeCapProbe = 0;
  private cooldown = 0;
  private pinned = false;

  constructor(tier: QualityTier, devicePixelRatio: number) {
    this.phone = tier === PHONE;
    this.max = Math.min(devicePixelRatio, tier.maxPixelRatio);
    this.min = Math.min(this.max, tier.minPixelRatio);
    this.ratio = this.max;
    this.ceiling = this.max;
  }

  public get pixelRatio(): number {
    return this.ratio;
  }

  /**
   * Debug API: hold the pixel ratio at `ratio` (clamped to the tier's maximum; `true` = the
   * maximum), or hand it back to the governor with `null`. Returns the ratio to apply now.
   */
  public pin(ratio: number | true | null): number {
    this.pinned = ratio !== null;
    this.sum = this.frames = this.at30 = this.goodWindows = this.badWindows = this.cooldown = this.beforeCapProbe = 0;
    if (ratio !== null) this.ratio = ratio === true ? this.max : Math.min(this.max, Math.max(0.25, ratio));
    return this.ratio;
  }

  /** `frameMs`: time since the previous frame. `steady`: visible, ordinary play. */
  public sample(frameMs: number, steady: boolean): number | null {
    if (this.pinned || this.min >= this.max) return null;
    if (!steady) {
      this.sum = this.frames = this.at30 = this.goodWindows = this.badWindows = this.beforeCapProbe = 0;
      return null;
    }
    // Drop an isolated stall without throwing away the preceding normal frames.
    if (frameMs > 120 || frameMs <= 0) return null;
    this.sum += frameMs;
    this.frames++;
    if (Math.abs(frameMs - 1000 / 30) < 3) this.at30++;
    if (this.sum < 1000) return null;
    const avg = this.sum / this.frames;
    // Alternating 16 and 50 ms frames also average 30 fps. A refresh cap has a
    // regular cadence on both sides of the probe, and can disappear mid-ride.
    const capped = this.at30 >= 0.8 * this.frames && Math.abs(avg - 1000 / 30) < 2.5;
    this.sum = this.frames = this.at30 = 0;
    if (avg < 29) this.budget = 1000 / 60;
    if (this.cooldown > 0) {
      this.cooldown--;
      const previous = this.beforeCapProbe;
      this.beforeCapProbe = 0;
      if (previous && capped) {
        this.budget = 1000 / 30;
        // Restore only the step that matched the cap. Higher resolutions may
        // already have proved too expensive even at 30 Hz.
        return this.set(previous);
      }
      return null;
    }

    this.sinceRaise++;
    if (avg > this.budget * 1.18) {
      this.goodWindows = 0;
      // One slow second can be anything (a chunk arriving, a train passing): wait for two
      if (++this.badWindows < 2 || this.ratio <= this.min) return null;
      this.badWindows = 0;
      this.beforeCapProbe = capped ? this.ratio : 0;
      this.cooldown = 1;
      // Back off after a failed increase to avoid repeatedly resizing render targets.
      // Every change reallocates the canvas and the render targets, which is a visible
      // hitch on a phone, so the governor must settle, not hunt.
      const next = this.set(this.ratio * 0.8);
      // The ceiling must match the rounded step or a no-op raise resets recovery.
      if (this.sinceRaise < 15) this.ceiling = this.ratio;
      return next;
    }
    this.badWindows = 0;
    if (avg < this.budget * 1.06) {
      // Restore phone detail promptly after leaving a demanding scene. Retry a
      // previously failed level only after a full minute of smooth rendering.
      this.goodWindows++;
      if (this.phone && this.goodWindows >= 60) this.ceiling = this.max;
      if (this.goodWindows >= (this.phone ? 8 : 20) && this.ratio < this.ceiling) {
        this.goodWindows = 0;
        this.cooldown = 1;
        this.sinceRaise = 0;
        return this.set(Math.min(this.ceiling, this.ratio * 1.25));
      }
    } else {
      this.goodWindows = 0;
    }
    return null;
  }

  private set(ratio: number): number | null {
    const next = Math.round(Math.min(this.max, Math.max(this.min, ratio)) * 100) / 100;
    if (next === this.ratio) return null;
    this.ratio = next;
    return next;
  }
}
