/**
 * Wires the feature switches (features.ts) and the hitch sections (hitches.ts) onto the
 * running game. Installed by the debug API only (dev server, or a build opened with ?debug),
 * so a player's game runs none of it.
 *
 * Two tools do almost all of the work:
 * - `hook()` replaces a method on one object (the instance, not its class) with a wrapper that
 *   times it into a named hitch section and, while its switch is off, skips it and returns a
 *   stand-in (an empty collider list, nothing at all).
 * - roots that only this module hides are switched with `visible`; trees and buildings, whose
 *   meshes the game itself shows and hides by level of detail, are taken off the camera's
 *   layer instead (not drawn, no shadow either), and chunks that stream in later get the same.
 */
import type * as THREE from 'three';
import type { ZarzeczeWorld } from '../world/ZarzeczeWorld';
import type { TrafficSystem } from '../world/TrafficSystem';
import type { SkyTrafficSystem } from '../world/SkyTrafficSystem';
import type { LakeLife } from '../world/LakeLife';
import type { VillagerSystem } from '../world/Villagers';
import type { LevelCrossingTrain } from '../world/LevelCrossingTrain';
import type { Vegetation } from '../world/Vegetation';
import type { WeatherSystem } from '../world/WeatherSystem';
import type { EnvironmentIBL } from '../world/EnvironmentIBL';
import type { MoodFilter } from '../world/MoodFilter';
import type { NissanSkyline } from '../vehicle/NissanSkyline';
import type { TireSmoke } from '../vehicle/TireSmoke';
import type { MudSpray } from '../vehicle/MudSpray';
import type { WaterFx } from '../vehicle/WaterFx';
import type { ArcadeMatch } from '../match/ArcadeMatch';
import type { HudManager } from '../hud/HudManager';
import type { AudioManager } from '../audio/AudioManager';
import { FEATURES, type FeatureName, onFeature } from './features';
import { breakableProps } from '../world/BreakableProps';
import { hitchSection } from './hitches';

/** What the game hands over (ViceVillageGame.createDebugHost() in main.ts). */
export interface GameFeatureTargets {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  world: ZarzeczeWorld;
  traffic: TrafficSystem;
  skyTraffic: SkyTrafficSystem;
  lakeLife: LakeLife;
  villagers: VillagerSystem;
  crossing: LevelCrossingTrain;
  vegetation: Vegetation | null;
  weather: WeatherSystem;
  envIbl: EnvironmentIBL;
  mood: MoodFilter;
  carModel: NissanSkyline;
  tireSmoke: TireSmoke;
  mudSpray: MudSpray;
  waterFx: WaterFx;
  match: ArcadeMatch;
  hud: HudManager;
  audio: AudioManager;
  /** Movers, timed only (no switch): `{ car: carPhysics, foot: walker, ... }`. */
  movers: Record<string, object>;
}

type AnyFn = (...args: unknown[]) => unknown;

interface HookOptions {
  /** Hitch section the call's time goes into. */
  section?: string;
  /** Switch that skips the call while off. */
  feature?: FeatureName;
  /** Stand-in run instead while the switch is off (its result is returned). */
  off?: AnyFn;
  /** Runs after the real call. */
  after?: () => void;
}

/** Names of the switches whose wiring failed (a renamed method): reported by `__vv.features()`. */
export const unavailableFeatures = new Map<FeatureName, string>();

function hook(obj: object, method: string, opts: HookOptions): void {
  const target = obj as Record<string, unknown>;
  const orig = target[method];
  if (typeof orig !== 'function') {
    const msg = `${obj.constructor?.name ?? 'object'}.${method} is not a function`;
    if (opts.feature) unavailableFeatures.set(opts.feature, msg);
    console.warn(`__vv features: ${msg}`);
    return;
  }
  const { section, feature, off, after } = opts;
  target[method] = function (this: unknown, ...args: unknown[]): unknown {
    const t0 = performance.now();
    let result: unknown;
    if (feature && !FEATURES[feature]) result = off?.(...args);
    else {
      result = (orig as AnyFn).apply(this, args);
      after?.();
    }
    if (section) hitchSection(section, performance.now() - t0);
    return result;
  };
}

const NONE: never[] = [];
const nothing = (): undefined => undefined;

/** Shows / hides objects that only this module hides. */
function toggleVisible(name: FeatureName, objects: () => Array<THREE.Object3D | null | undefined>): void {
  onFeature(name, (on) => {
    for (const o of objects()) if (o) o.visible = on;
  });
}

export function bindGameFeatures(t: GameFeatureTargets): { tick(): void } {
  const parts = t.world.debugParts();
  const priv = <T>(obj: object, key: string): T | undefined => (obj as Record<string, unknown>)[key] as T | undefined;

  // ---- actors
  hook(t.traffic, 'update', { section: 'traffic', feature: 'traffic' });
  hook(t.traffic, 'getDynamicColliders', { feature: 'traffic', off: () => NONE });
  hook(t.traffic, 'getCarPoses', { feature: 'traffic', off: () => NONE });
  hook(t.traffic, 'debugCars', { feature: 'traffic', off: () => [] });
  toggleVisible('traffic', () => [t.traffic.group]);

  hook(t.skyTraffic, 'update', { section: 'skyTraffic', feature: 'skyTraffic' });
  toggleVisible('skyTraffic', () => [t.skyTraffic.group]);

  hook(t.lakeLife, 'update', { section: 'lakeLife', feature: 'lakeLife' });
  hook(t.lakeLife, 'getCircles', { feature: 'lakeLife', off: () => NONE });
  toggleVisible('lakeLife', () => [t.lakeLife.group]);
  hook(t.villagers, 'update', { section: 'villagers', feature: 'villagers' });
  hook(t.villagers, 'getColliders', { feature: 'villagers', off: () => NONE });
  hook(t.villagers, 'getWalkers', { feature: 'villagers', off: () => NONE });
  hook(t.villagers, 'getCrossers', { feature: 'villagers', off: () => NONE });
  toggleVisible('villagers', () => [t.villagers.group]);

  hook(t.crossing, 'update', { section: 'train', feature: 'train' });
  hook(t.crossing, 'getColliders', { feature: 'train', off: () => NONE });
  hook(t.crossing, 'getTrafficGates', { feature: 'train', off: () => NONE });
  hook(t.crossing, 'getTrainSound', { feature: 'train', off: () => null });
  toggleVisible('train', () => [t.crossing.group]);

  hook(t.match, 'update', { section: 'match', feature: 'match' });
  onFeature('match', (on) => t.match.setDrawn(on));

  // ---- scenery
  const { vegetation } = t;
  if (vegetation) {
    hook(vegetation, 'update', { section: 'grass', feature: 'grass' });
    toggleVisible('grass', () => [vegetation.group]);
  }

  hook(parts.skyline, 'update', { section: 'skyline', feature: 'skyline' });
  toggleVisible('skyline', () => [parts.skyline.group]);

  hook(parts.streamer, 'update', { section: 'streaming' });
  hook(parts.scheduler, 'run', { section: 'streaming' });
  onFeature('chunks', () => parts.streamer.debugRefresh());
  onFeature('farTerrain', () => parts.streamer.debugRefresh());

  // Trees and buildings: off the camera layer (the game toggles their `visible` by level of detail)
  const savedMask = new WeakMap<THREE.Object3D, number>();
  const tagOf = (o: THREE.Object3D): FeatureName | null => {
    const tag = o.userData.vvFeature as FeatureName | undefined;
    if (tag) return tag;
    if (o.name.startsWith('trees-') || o.name === 'mtb-forest') return 'trees';
    if (o.name === 'ZarzeczeBuildings') return 'buildings';
    return null;
  };
  const applyLayers = (): void => {
    t.scene.traverse((o) => {
      const tag = tagOf(o);
      if (!tag) return;
      const on = FEATURES[tag];
      o.traverse((d) => {
        if (!on && !savedMask.has(d)) {
          savedMask.set(d, d.layers.mask);
          d.layers.mask = 0;
        } else if (on && savedMask.has(d)) {
          d.layers.mask = savedMask.get(d)!;
          savedMask.delete(d);
        }
      });
    });
  };
  onFeature('trees', applyLayers);
  onFeature('buildings', applyLayers);
  onFeature('furniture', applyLayers);

  // ---- lighting and post
  onFeature('shadows', (on) => {
    t.renderer.shadowMap.enabled = on;
  });
  onFeature('shadowNear', (on) => {
    parts.sunLight.castShadow = on;
  });
  onFeature('shadowFar', (on) => {
    parts.farShadowLight.castShadow = on;
    parts.farShadowLight.shadow.needsUpdate = true;
  });
  hook(t.world, 'update', {
    section: 'world',
    after: () => {
      // The world turns the lamps on at dusk every frame; keep them off while switched off
      if (!FEATURES.lampLights) for (const pl of parts.streetPointLights) pl.visible = false;
    },
  });
  hook(t.world, 'getActiveColliders', { section: 'colliders' });
  hook(t.envIbl, 'update', { section: 'ibl', feature: 'ibl' });
  hook(t.mood, 'update', { section: 'mood', feature: 'mood' });
  hook(t.mood, 'render', {
    section: 'render',
    feature: 'mood',
    off: () => {
      t.renderer.setRenderTarget(null);
      t.renderer.render(t.scene, t.camera);
    },
  });
  hook(t.carModel, 'renderMirrors', { section: 'mirrors', feature: 'mirrors' });
  hook(t.carModel, 'updateVisuals', { section: 'carVisuals' });

  // ---- effects
  hook(t.weather, 'update', { section: 'weather' });
  hook(t.weather, 'applyClouds', { feature: 'clouds' });
  toggleVisible('clouds', () => [priv<THREE.Mesh>(t.weather, 'cloudMesh')]);

  hook(t.tireSmoke, 'update', { section: 'tyreSmoke', feature: 'tyreSmoke' });
  hook(t.tireSmoke, 'emitFromTire', { feature: 'tyreSmoke', off: nothing });
  hook(t.tireSmoke, 'burst', { feature: 'tyreSmoke', off: nothing });
  toggleVisible('tyreSmoke', () => [t.tireSmoke.points]);

  hook(t.mudSpray, 'update', { section: 'mud', feature: 'mud' });
  hook(t.mudSpray, 'emit', { feature: 'mud', off: nothing });
  hook(t.mudSpray, 'burstImpact', { feature: 'mud', off: nothing });
  toggleVisible('mud', () => [t.mudSpray.mesh]);

  hook(t.waterFx, 'update', { section: 'waterFx', feature: 'waterFx' });
  for (const m of ['emitSpray', 'emitFoam', 'splash']) hook(t.waterFx, m, { feature: 'waterFx', off: nothing });
  toggleVisible('waterFx', () => [t.waterFx.group]);

  hook(breakableProps, 'update', { section: 'breakables', feature: 'breakables' });
  toggleVisible('breakables', () => [breakableProps.group]);

  // ---- outside the scene
  hook(t.hud, 'update', { section: 'hud', feature: 'hud' });
  for (const m of ['updateDriving', 'setRainIntensity', 'setTrainRumble', 'setTrailRoll']) {
    hook(t.audio, m, { section: m === 'updateDriving' ? 'audio' : undefined, feature: 'audio', off: nothing });
  }
  onFeature('audio', (on) => {
    const ctx = priv<AudioContext | null>(t.audio, 'ctx');
    if (ctx) void (on ? ctx.resume() : ctx.suspend()).catch(() => undefined);
  });

  // ---- movers (timed only)
  for (const [name, mover] of Object.entries(t.movers)) hook(mover, 'update', { section: `physics:${name}` });

  let frame = 0;
  return {
    /** Every frame: chunks streamed in while trees, buildings or furniture are off get hidden too. */
    tick(): void {
      if ((!FEATURES.trees || !FEATURES.buildings || !FEATURES.furniture) && ++frame % 30 === 0) applyLayers();
    },
  };
}
