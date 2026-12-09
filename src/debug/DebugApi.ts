/**
 * Debug and screenshot API: `window.__vv`.
 *
 * One place to put the game into a known state (where, in what, when, in which weather,
 * seen from where) and to read back what it is doing. `scripts/shot.mjs` drives it from
 * headless Chrome; the same scene works by hand as URL parameters, e.g.
 * `?pos=455,300,90&vehicle=mtb&time=21&weather=storm&ui=0`.
 *
 * Present in the Vite dev server always, in a production build only with `?debug`.
 * New debug needs go here (or into DebugHost in main.ts), not into one-off scripts.
 */
import type * as THREE_NS from 'three';
import type { CarState } from '../vehicle/CarPhysics';
import type { WeatherState, WeatherSystem } from '../world/WeatherSystem';
import { getLocationName, getTerrainHeight, getWaterFloorY, isPointInLake } from '../world/mapData';
import { countFrozen, findFrozenDrift } from '../world/sceneGraph';

export type DebugVehicle = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';
const VEHICLES: DebugVehicle[] = ['car', 'roadbike', 'mtb', 'foot', 'boat'];
const WEATHERS: WeatherState[] = ['clear', 'cloudy', 'overcast', 'lightRain', 'storm', 'fog'];

/** Values the frame loop in main.ts reads every frame; null means "game decides". */
export interface DebugOverrides {
  time: number | null;
  camera: { pos: [number, number, number]; look: [number, number, number]; fov: number | null } | null;
  onFrame: (() => void) | null;
  /** Called first thing in the frame loop, so the API can time the frame's JavaScript. */
  onFrameStart: (() => void) | null;
}

/** What the game lets the debug API touch (built by ViceVillageGame.createDebugHost()). */
export interface DebugHost {
  THREE: typeof THREE_NS;
  scene: THREE_NS.Scene;
  camera: THREE_NS.PerspectiveCamera;
  renderer: THREE_NS.WebGLRenderer;
  overrides: DebugOverrides;
  weather: WeatherSystem;
  isStarted(): boolean;
  isIntro(): boolean;
  skipIntro(): void;
  isStreaming(): boolean;
  getQuality(): { tier: string; pixelRatio: number };
  getTraffic(): Array<{ model: string; pos: [number, number, number]; headingDeg: number; speedKmh: number }>;
  pinPixelRatio(ratio: number | true | null): void;
  getVehicle(): string;
  getState(): CarState;
  getWalkerPose(): string;
  getCameraMode(): string;
  getTime(): number;
  isDark(): boolean;
  setWeather(state: WeatherState): void;
  setVehicle(mode: string): boolean;
  teleport(x: number, z: number, heading: number | null, snapToRoad: boolean): void;
}

/**
 * A scene: every field is optional, and only the fields given are changed.
 * Applied in this order: intro, vehicle, pos, time, weather, camera, pixelRatio, ui.
 */
export interface DebugScene {
  /** Mover to be in. Switched the way the F key does it. */
  vehicle?: DebugVehicle;
  /** `[x, z]` or `[x, z, headingDeg]` in world metres. Heading: 0 = north (-Z), 90 = west, 180 = south, 270 = east. */
  pos?: [number, number] | [number, number, number];
  /** Snap `pos` to the nearest road; with no heading given, face along it. */
  snap?: boolean;
  /** Hour of day 0..24, pinned until `null` hands the clock back. */
  time?: number | null;
  /** Weather state, held until changed (the automatic weather stops). */
  weather?: WeatherState;
  /** Fixed camera position `[x, y, z]`, y in world metres (see `ground()`); `null` returns to the game camera. */
  cam?: [number, number, number] | null;
  /** Point the fixed camera looks at. Default: the active mover. */
  look?: [number, number, number];
  /** Field of view of the fixed camera in degrees. */
  fov?: number;
  /** `false` hides every DOM layer (HUD, toasts, vignette) so only the 3D world shows. */
  ui?: boolean;
  /** `true` keeps the opening at the level crossing; by default a scene skips it. */
  intro?: boolean;
  /** Show the debug read-out (also F3). */
  overlay?: boolean;
  /** Extra frames to render after the world has finished streaming. Default 8. */
  /**
   * Canvas pixel ratio. A scene holds it at the quality tier's maximum, so two captures
   * never differ because the frame-rate governor (mobile tier) stepped the resolution in
   * between. A number holds that ratio instead; `null` lets the governor run.
   */
  pixelRatio?: number | null;
  settleFrames?: number;
}

const round = (v: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const radToDeg = (r: number): number => ((((r * 180) / Math.PI) % 360) + 360) % 360;

export function installDebugApi(host: DebugHost) {
  const style = document.createElement('style');
  style.textContent = `
    body.vv-no-ui > *:not(#game-root):not(#vv-debug-overlay) { display: none !important; }
    #vv-debug-overlay { position: fixed; top: 8px; left: 8px; z-index: 99999; margin: 0; padding: 8px 10px;
      font: 11px/1.45 ui-monospace, Menlo, monospace; color: #d7ffe0; background: rgba(0, 0, 0, .72);
      border-radius: 6px; pointer-events: none; white-space: pre; }`;
  document.head.append(style);

  // Per-frame counters. The frame is drawn in several passes (mirrors, scene, post-process),
  // so the renderer's own per-render reset would report the last pass only.
  host.renderer.info.autoReset = false;
  let fps = 0;
  let frameCount = 0;
  let fpsFrames = 0;
  let fpsSince = performance.now();
  const lastRender = { calls: 0, triangles: 0 };
  let overlayEl: HTMLPreElement | null = null;
  let overlayTick = 0;
  const status = { ready: false, error: null as string | null };
  let frameWaiters: Array<{ left: number; resolve: () => void }> = [];

  // JavaScript time of one frame (simulation + draw-call submission; GPU time is not in it)
  let frameStart = 0;
  let jsMsSum = 0;
  let jsMsMax = 0;
  let jsMsFrames = 0;
  const jsMs = { avg: 0, max: 0 };
  let crashRequested = false;
  host.overrides.onFrameStart = () => {
    if (crashRequested) throw new Error('__vv.crash(): debug crash in the frame loop');
    frameStart = performance.now();
  };

  host.overrides.onFrame = () => {
    const spent = performance.now() - frameStart;
    jsMsSum += spent;
    jsMsMax = Math.max(jsMsMax, spent);
    jsMsFrames++;
    const info = host.renderer.info;
    lastRender.calls = info.render.calls;
    lastRender.triangles = info.render.triangles;
    info.reset();
    frameCount++;
    fpsFrames++;
    const now = performance.now();
    if (now - fpsSince >= 500) {
      fps = (fpsFrames * 1000) / (now - fpsSince);
      jsMs.avg = jsMsSum / jsMsFrames;
      jsMs.max = jsMsMax;
      jsMsSum = jsMsMax = jsMsFrames = 0;
      fpsFrames = 0;
      fpsSince = now;
    }
    if (frameWaiters.length) {
      for (const w of frameWaiters) if (--w.left <= 0) w.resolve();
      frameWaiters = frameWaiters.filter((w) => w.left > 0);
    }
    if (overlayEl && ++overlayTick % 10 === 0) overlayEl.textContent = overlayText();
  };

  /** Resolves after `n` more rendered frames. */
  const frames = (n = 1): Promise<void> =>
    new Promise((resolve) => frameWaiters.push({ left: Math.max(1, Math.round(n)), resolve }));

  /** Feet / wheel height of the ground at (x, z): terrain, or the water surface over a lake. */
  const ground = (x: number, z: number): number => (isPointInLake(x, z) ? getWaterFloorY(x, z, 0) : getTerrainHeight(x, z));

  /** Everything worth asserting on, as plain JSON. */
  const state = () => {
    const s = host.getState();
    const cam = host.camera;
    const w = host.weather;
    const vehicle = host.getVehicle();
    return {
      ready: status.ready,
      intro: host.isIntro(),
      vehicle,
      pose: vehicle === 'foot' ? host.getWalkerPose() : null,
      pos: [round(s.position.x), round(s.position.y), round(s.position.z)],
      headingDeg: round(radToDeg(s.heading), 1),
      speedKmh: round(s.speedKmh, 1),
      onRoad: s.isOnRoad,
      inWater: s.inWater,
      inLake: isPointInLake(s.position.x, s.position.z),
      drifting: s.isDrifting,
      reversing: s.isReversing,
      terrainY: round(getTerrainHeight(s.position.x, s.position.z)),
      location: getLocationName(s.position.x, s.position.z),
      time: round(host.getTime()),
      timePinned: host.overrides.time !== null,
      dark: host.isDark(),
      weather: {
        state: w.state,
        rain: round(w.rainIntensity),
        fog: round(w.fogDensity),
        wetness: round(w.wetness),
        grip: round(w.gripFactor),
      },
      camera: {
        mode: host.overrides.camera ? 'fixed' : host.getCameraMode(),
        pos: [round(cam.position.x), round(cam.position.y), round(cam.position.z)],
        fov: round(cam.fov, 1),
      },
      streaming: host.isStreaming(),
      ui: !document.body.classList.contains('vv-no-ui'),
      viewport: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
      quality: host.getQuality(),
      render: {
        fps: round(fps, 1),
        jsMs: round(jsMs.avg, 1),
        jsMsMax: round(jsMs.max, 1),
        frame: frameCount,
        calls: lastRender.calls,
        triangles: lastRender.triangles,
        geometries: host.renderer.info.memory.geometries,
        textures: host.renderer.info.memory.textures,
      },
    };
  };

  const overlayText = (): string => {
    const s = state();
    return [
      `${s.vehicle}${s.pose ? ` (${s.pose})` : ''}  ${s.speedKmh} km/h  ${s.location}`,
      `pos ${s.pos.join(', ')}  heading ${s.headingDeg}°  terrain ${s.terrainY}`,
      `road ${s.onRoad}  water ${s.inWater}  drift ${s.drifting}  dark ${s.dark}`,
      `time ${s.time}${s.timePinned ? ' (pinned)' : ''}  ${s.weather.state}  rain ${s.weather.rain}  fog ${s.weather.fog}  grip ${s.weather.grip}`,
      `cam ${s.camera.mode}  ${s.camera.pos.join(', ')}  fov ${s.camera.fov}`,
      `${s.quality.tier} @${s.quality.pixelRatio}x  ${s.render.fps} fps  js ${s.render.jsMs} ms (max ${s.render.jsMsMax})  ${s.render.calls} calls  ${(s.render.triangles / 1000).toFixed(0)}k tris  geo ${s.render.geometries}  tex ${s.render.textures}${s.streaming ? '  streaming…' : ''}`,
    ].join('\n');
  };

  const overlay = (on: boolean): void => {
    if (on && !overlayEl) {
      overlayEl = document.createElement('pre');
      overlayEl.id = 'vv-debug-overlay';
      overlayEl.textContent = overlayText();
      document.body.append(overlayEl);
    } else if (!on && overlayEl) {
      overlayEl.remove();
      overlayEl = null;
    }
  };

  /** Waits for the streamed world around the player, then renders `settleFrames` more. */
  const settle = async (settleFrames = 8, timeoutMs = 30000): Promise<void> => {
    const deadline = performance.now() + timeoutMs;
    await frames(2); // the streamer notices a new position on the next world update
    while (host.isStreaming() && performance.now() < deadline) await frames(1);
    await frames(settleFrames);
  };

  const num = (v: unknown, name: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`__vv: "${name}" must be a finite number, got ${JSON.stringify(v)}`);
    return v;
  };
  const triple = (v: unknown, name: string): [number, number, number] => {
    if (!Array.isArray(v) || v.length !== 3) throw new Error(`__vv: "${name}" must be [x, y, z]`);
    return [num(v[0], name), num(v[1], name), num(v[2], name)];
  };

  /** Puts the game into `scene` and resolves with `state()` once the world has settled. */
  const apply = async (scene: DebugScene = {}): Promise<ReturnType<typeof state>> => {
    if (!host.isStarted()) throw new Error('__vv: the game has not started yet; wait for __vv.ready');
    if (!scene.intro) host.skipIntro();

    if (scene.vehicle !== undefined) {
      if (!VEHICLES.includes(scene.vehicle)) throw new Error(`__vv: unknown vehicle "${scene.vehicle}" (${VEHICLES.join(', ')})`);
      if (!host.setVehicle(scene.vehicle)) throw new Error(`__vv: could not switch to "${scene.vehicle}" from "${host.getVehicle()}"`);
    }

    if (scene.pos !== undefined) {
      if (!Array.isArray(scene.pos) || scene.pos.length < 2) throw new Error('__vv: "pos" must be [x, z] or [x, z, headingDeg]');
      const x = num(scene.pos[0], 'pos');
      const z = num(scene.pos[1], 'pos');
      const heading = scene.pos.length > 2 ? (num(scene.pos[2], 'pos') * Math.PI) / 180 : null;
      const boat = host.getVehicle() === 'boat';
      if (boat && !isPointInLake(x, z)) throw new Error(`__vv: the boat cannot be placed on land at ${x}, ${z}`);
      host.teleport(x, z, heading, !!scene.snap && !boat);
    }

    if (scene.time !== undefined) host.overrides.time = scene.time === null ? null : ((num(scene.time, 'time') % 24) + 24) % 24;

    if (scene.weather !== undefined) {
      if (!WEATHERS.includes(scene.weather)) throw new Error(`__vv: unknown weather "${scene.weather}" (${WEATHERS.join(', ')})`);
      host.setWeather(scene.weather);
    }

    if (scene.cam === null) {
      host.overrides.camera = null;
    } else if (scene.cam !== undefined || (host.overrides.camera && (scene.look !== undefined || scene.fov !== undefined))) {
      const prev = host.overrides.camera;
      const p = host.getState().position;
      host.overrides.camera = {
        pos: scene.cam !== undefined ? triple(scene.cam, 'cam') : prev!.pos,
        look: scene.look !== undefined ? triple(scene.look, 'look') : prev?.look ?? [p.x, p.y + 1, p.z],
        fov: scene.fov !== undefined ? num(scene.fov, 'fov') : prev?.fov ?? null,
      };
    }

    host.pinPixelRatio(scene.pixelRatio === undefined ? true : scene.pixelRatio === null ? null : num(scene.pixelRatio, 'pixelRatio'));
    if (scene.ui !== undefined) document.body.classList.toggle('vv-no-ui', !scene.ui);
    if (scene.overlay !== undefined) overlay(scene.overlay);

    await settle(scene.settleFrames);
    return state();
  };

  /** Scene from the page URL (`?pos=455,300,90&vehicle=mtb&time=21&weather=storm&cam=…&look=…&ui=0`), or null. */
  const sceneFromUrl = (): DebugScene | null => {
    const q = new URLSearchParams(location.search);
    const scene: DebugScene = {};
    const list = (key: string): number[] | undefined => (q.has(key) ? q.get(key)!.split(',').map(Number) : undefined);
    const flag = (key: string): boolean | undefined => (q.has(key) ? !['0', 'false', 'off'].includes(q.get(key)!) : undefined);
    const pos = list('pos');
    if (pos) scene.pos = pos as [number, number, number];
    const cam = list('cam');
    if (cam) scene.cam = cam as [number, number, number];
    const look = list('look');
    if (look) scene.look = look as [number, number, number];
    if (q.has('vehicle')) scene.vehicle = q.get('vehicle') as DebugVehicle;
    if (q.has('weather')) scene.weather = q.get('weather') as WeatherState;
    if (q.has('time')) scene.time = Number(q.get('time'));
    if (q.has('fov')) scene.fov = Number(q.get('fov'));
    if (q.has('pixelRatio')) scene.pixelRatio = q.get('pixelRatio') === 'auto' ? null : Number(q.get('pixelRatio'));
    for (const key of ['snap', 'ui', 'intro', 'overlay'] as const) {
      const v = flag(key);
      if (v !== undefined) scene[key] = v;
    }
    return Object.keys(scene).length ? scene : null;
  };

  // F3 is not a game key in any movement mode, and the read-out is not player-facing
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F3') return;
    e.preventDefault();
    overlay(!overlayEl);
  });

  /**
   * What the scene holds in memory, estimated from the scene graph: textures as uncompressed
   * pixels with their mip chain (what the GPU keeps, whatever the file format was), geometry
   * as its buffers. The browser keeps the decoded image of most textures as well, and the
   * geometry twice (JavaScript and GPU), so the real cost is up to twice these numbers.
   * `topTextures` lists the largest ones with the object and material slot that use them.
   */
  const memory = (top = 15) => {
    const T = host.THREE;
    const textures = new Map<string, { tex: THREE_NS.Texture; owner: string; slot: string }>();
    const geometries = new Set<THREE_NS.BufferGeometry>();
    const note = (value: unknown, owner: string, slot: string): void => {
      const tex = value as THREE_NS.Texture | null;
      if (tex && tex.isTexture && !textures.has(tex.uuid)) textures.set(tex.uuid, { tex, owner, slot });
    };
    host.scene.traverse((obj) => {
      const mesh = obj as THREE_NS.Mesh;
      const owner = obj.name || obj.parent?.name || obj.type;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
      for (const mat of mats) {
        for (const [slot, value] of Object.entries(mat as unknown as Record<string, unknown>)) note(value, owner, slot);
        const uniforms = (mat as THREE_NS.ShaderMaterial).uniforms;
        if (uniforms) for (const [slot, u] of Object.entries(uniforms)) note(u?.value, owner, slot);
      }
      const shadowMap = (obj as THREE_NS.DirectionalLight).shadow?.map;
      if (shadowMap) note(shadowMap.texture, owner, 'shadow map');
    });
    note(host.scene.background, 'scene', 'background');
    note(host.scene.environment, 'scene', 'environment');

    let textureBytes = 0;
    const sized: Array<{ mb: number; text: string }> = [];
    for (const { tex, owner, slot } of textures.values()) {
      const image = (tex.image ?? {}) as { width?: number; height?: number };
      const w = image.width ?? 0;
      const h = image.height ?? 0;
      const bytesPerPixel = tex.type === T.FloatType ? 16 : tex.type === T.HalfFloatType ? 8 : 4;
      const mips = tex.generateMipmaps || (tex.mipmaps?.length ?? 0) > 1 ? 4 / 3 : 1;
      const bytes = w * h * bytesPerPixel * mips * ((tex as THREE_NS.CubeTexture).isCubeTexture ? 6 : 1);
      textureBytes += bytes;
      sized.push({ mb: bytes / 1048576, text: `${w}x${h} ${owner} ${slot}` });
    }
    let geometryBytes = 0;
    for (const geo of geometries) {
      for (const attr of Object.values(geo.attributes)) geometryBytes += (attr as THREE_NS.BufferAttribute).array.byteLength;
      if (geo.index) geometryBytes += geo.index.array.byteLength;
    }
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    return {
      textureMB: round(textureBytes / 1048576, 1),
      textureCount: textures.size,
      geometryMB: round(geometryBytes / 1048576, 1),
      geometryCount: geometries.size,
      /** Objects three.js has on the GPU right now; a number that only grows while driving is a leak. */
      gpu: { ...host.renderer.info.memory, programs: host.renderer.info.programs?.length ?? 0 },
      jsHeapMB: heap ? round(heap / 1048576, 1) : null,
      topTextures: sized.sort((a, b) => b.mb - a.mb).slice(0, top).map((t) => `${round(t.mb, 1)} MB ${t.text}`),
    };
  };

  const api = {
    /** True once the game runs and any scene from the URL has been applied. */
    get ready(): boolean {
      return status.ready;
    },
    /** Set instead of `ready` when the URL scene could not be applied. */
    get error(): string | null {
      return status.error;
    },
    apply,
    /**
     * Makes every following frame throw, the way a real bug in the frame loop would: after
     * three failed frames the crash dialog opens (src/crash/CrashDialog.ts). `'graphics'`
     * drops the WebGL context instead, as iOS does to a tab that runs out of memory.
     */
    crash(kind: 'frame' | 'graphics' = 'frame'): void {
      if (kind === 'graphics') host.renderer.getContext().getExtension('WEBGL_lose_context')?.loseContext();
      else crashRequested = true;
    },
    state,
    frames,
    settle,
    ground,
    overlay,
    /**
     * Scenery with frozen matrices (sceneGraph.ts): how many objects, and the ones whose
     * position / rotation / scale something still writes to (must be empty).
     */
    frozen: (): { count: number; drift: string[] } => ({
      count: countFrozen(host.scene),
      drift: findFrozenDrift(host.scene),
    }),
    /** Every NPC traffic car: body type, position, heading, speed. */
    traffic: () => host.getTraffic(),
    memory,
    vehicles: VEHICLES,
    weathers: WEATHERS,
    /** Raw handles for one-off scene-graph checks: `__vv.scene.getObjectByName(…)`. */
    THREE: host.THREE,
    scene: host.scene,
    camera: host.camera,
    renderer: host.renderer,
    /** Called by boot() in main.ts once the loading screen is done. */
    onGameReady(): void {
      const scene = sceneFromUrl();
      if (!scene) {
        status.ready = true;
        return;
      }
      apply(scene).then(
        () => {
          status.ready = true;
        },
        (err: unknown) => {
          status.error = err instanceof Error ? err.message : String(err);
          console.error(status.error);
        }
      );
    },
  };
  (window as unknown as { __vv?: unknown }).__vv = api;
  return api;
}
