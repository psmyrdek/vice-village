/**
 * Feature switches: named parts of the game that a debug session can turn off and on again,
 * to find out which one costs a frame (bisecting a hitch or a slow scene) or draws a pixel.
 *
 * Every switch is on by default and players never see this module do anything: a switch is
 * flipped only through the debug API (`__vv.features(...)`, the `features` scene field of
 * `__vv.apply()`, `?features=` in the URL, `--features` in scripts/shot.mjs). It is a bisecting
 * tool, not a quality tier: anything a player should get less of on a phone belongs in
 * src/quality.ts.
 *
 * Off means the part does not run: its per-frame update is skipped and its meshes are not
 * drawn (no CPU and no GPU cost). Turning it on again resumes it where it was. How each switch
 * is wired is in gameFeatures.ts (most of them) or reads `FEATURES` directly in the code that
 * owns it (WorldStreamer).
 */
import type * as THREE from 'three';

export const FEATURE_DEFS = [
  // Actors
  { name: 'trafficDetail', what: 'Blender bodywork and wheels on nearby NPC cars' },
  { name: 'traffic', what: 'NPC cars: simulation, drawing, their colliders and honks' },
  { name: 'cyclists', what: 'cyclists among the NPC traffic (needs traffic)' },
  { name: 'skyTraffic', what: 'aircraft and gulls over the basin' },
  { name: 'lakeLife', what: 'sailboats, swimmers and buoys on the lake, and their boat obstacles' },
  { name: 'villagers', what: 'villagers on foot: simulation, drawing, their colliders, and NPC cars stopping for them' },
  { name: 'train', what: 'level-crossing train and barriers (traffic does not wait, nothing collides)' },
  // Scenery
  { name: 'grass', what: 'grass, bushes and reeds (Vegetation)' },
  { name: 'trees', what: 'tree meshes, core, chunks and MTB forest (drawing only: trunks stay solid)' },
  { name: 'buildings', what: 'house meshes, core and chunks (drawing only: walls stay solid)' },
  { name: 'furniture', what: 'street furniture meshes, core and chunks: pavements, lamps, signs, stops, guardrails (drawing only: all stays solid)' },
  { name: 'summits', what: 'scenery of Góra Żar and Przełęcz Kocierska: reservoir, hotel and funicular (including boarding and car collisions)' },
  { name: 'chunks', what: 'streamed outer-basin content: roads, houses, trees, bridges, signs and their colliders' },
  { name: 'instanceCull', what: 'trim static tree and house instances for each view and sun cascade' },
  { name: 'chunkCull', what: 'skip scenery batches beyond the view and shadow cameras' },
  { name: 'farTerrain', what: 'far terrain tiles (3 to 5 tiles out): not built, not drawn' },
  { name: 'skyline', what: 'distant relief beyond the far plane (DistantRelief)' },
  // Lighting and post
  { name: 'bounce', what: 'local sky visibility and diffuse bounce from walls and ground' },
  { name: 'groundShade', what: 'soft contact shade around tree trunks and foundations' },
  { name: 'shadows', what: 'every shadow map (renderer.shadowMap.enabled)' },
  { name: 'shadowNear', what: 'near sun shadow cascade (92 m around the mover)' },
  { name: 'shadowFar', what: 'far sun shadow cascade (370 m)' },
  { name: 'lampLights', what: 'street-lamp point lights (the lamps still glow)' },
  { name: 'ibl', what: 'environment map updates (the current map stays)' },
  { name: 'mood', what: 'post-processing (MoodFilter): off renders straight to the canvas' },
  { name: 'mirrors', what: 'the car mirrors render passes' },
  // Effects
  { name: 'snow', what: 'snowflakes and settled snow (weather still sets grip)' },
  { name: 'rain', what: 'rain particles (the weather still sets grip, wetness and sound)' },
  { name: 'cloudLight', what: 'project cloud cover onto sunlit surfaces' },
  { name: 'clouds', what: 'sky dome, sun, stars and clouds' },
  { name: 'tyreSmoke', what: 'tyre smoke particles' },
  { name: 'mud', what: 'mud clods thrown by tyres' },
  { name: 'waterFx', what: 'spray, foam and wakes on the water' },
  { name: 'breakables', what: 'breakable roadside poles, signs, lamps and delineators' },
  { name: 'match', what: 'arcade football match: simulation and players (a running match freezes, hidden)' },
  { name: 'loops', what: 'Free-route races and compass' },
  { name: 'winter', what: 'skiing and snowboarding on Skrzyczne' },
  { name: 'hoops', what: 'basketball round on the school court (HoopGame)' },
  // Outside the 3D scene
  { name: 'hud', what: 'per-frame HUD update (speedometer, clock, minimap)' },
  { name: 'audio', what: 'Web Audio: context suspended, no per-frame sound updates' },
] as const satisfies ReadonlyArray<{ name: string; what: string }>;

export type FeatureName = (typeof FEATURE_DEFS)[number]['name'];
export const FEATURE_NAMES: readonly FeatureName[] = FEATURE_DEFS.map((d) => d.name);

/** Read by the code that owns a switch. All true unless a debug session changed them. */
export const FEATURES = Object.fromEntries(FEATURE_NAMES.map((n) => [n, true])) as Record<FeatureName, boolean>;

type Listener = (on: boolean) => void;
const listeners = new Map<FeatureName, Listener[]>();

/** Runs `fn` whenever the switch changes (not at registration). */
export function onFeature(name: FeatureName, fn: Listener): void {
  const list = listeners.get(name) ?? [];
  list.push(fn);
  listeners.set(name, list);
}

export function isFeatureName(name: string): name is FeatureName {
  return (FEATURE_NAMES as readonly string[]).includes(name);
}

/**
 * Reads a switch list: `"traffic=0,shadows=0"`, `"all=0,traffic=1"` (everything off but
 * traffic), `"-traffic,-grass"` (off), `"+traffic"` or `"traffic"` (on). Values 0 / off /
 * false turn off, anything else on. An object `{ traffic: false }` works too. Later entries
 * win. Throws on an unknown name, listing the known ones.
 */
export function parseFeatureSpec(spec: string | Record<string, boolean | number | string>): Map<FeatureName, boolean> {
  const out = new Map<FeatureName, boolean>();
  const entries: Array<[string, boolean]> = [];
  if (typeof spec === 'string') {
    for (const raw of spec.split(/[,\s]+/)) {
      const tok = raw.trim();
      if (!tok) continue;
      if (tok.startsWith('-')) entries.push([tok.slice(1), false]);
      else if (tok.startsWith('+')) entries.push([tok.slice(1), true]);
      else {
        const [k, v] = tok.split('=');
        entries.push([k, v === undefined ? true : !['0', 'off', 'false', 'no'].includes(v.toLowerCase())]);
      }
    }
  } else {
    for (const [k, v] of Object.entries(spec)) entries.push([k, !(v === false || v === 0 || ['0', 'off', 'false', 'no'].includes(String(v).toLowerCase()))]);
  }
  for (const [k, on] of entries) {
    if (k === 'all') {
      for (const n of FEATURE_NAMES) out.set(n, on);
    } else if (isFeatureName(k)) out.set(k, on);
    else throw new Error(`__vv: unknown feature "${k}" (all, ${FEATURE_NAMES.join(', ')})`);
  }
  return out;
}

/** Turns a switch on or off; returns whether it changed. */
export function setFeature(name: FeatureName, on: boolean): boolean {
  if (FEATURES[name] === on) return false;
  FEATURES[name] = on;
  for (const fn of listeners.get(name) ?? []) fn(on);
  return true;
}

/** Applies a switch list (see parseFeatureSpec); names not in it keep their state. */
export function applyFeatureSpec(spec: string | Record<string, boolean | number | string>): FeatureName[] {
  const changed: FeatureName[] = [];
  for (const [name, on] of parseFeatureSpec(spec)) if (setFeature(name, on)) changed.push(name);
  return changed;
}

/** The switches that are off, as a spec (`"traffic=0,grass=0"`); empty when all are on. */
export function featureString(): string {
  return FEATURE_NAMES.filter((n) => !FEATURES[n]).map((n) => `${n}=0`).join(',');
}

/** Marks an object as belonging to a feature, for switches that hide by tag (see gameFeatures.ts). */
export function tagFeature(obj: THREE.Object3D, name: FeatureName): void {
  obj.userData.vvFeature = name;
}
