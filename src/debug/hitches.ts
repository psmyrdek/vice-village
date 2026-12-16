/**
 * Hitch telemetry: long frames, recorded with what was going on when they happened.
 *
 * The debug API (DebugApi.ts) calls `frameStart()` / `frameEnd()` around every frame. A frame
 * is a hitch when the time since the previous frame started is over `thresholdMs` (default
 * 50 ms) and over 1.8 times the median of the last 60 frames (so a slow but steady phone frame
 * is not a hitch, a sudden one is). Each hitch keeps its frame time, its own JavaScript time,
 * the sections that ran long in it (per-system update times, see gameFeatures.ts), what the
 * world did since the frame before (`events`: terrain tiles and chunks built, with their own
 * cost), how many shader programs, textures and geometries reached the GPU in it, long tasks
 * the browser saw between frames, and the context (mover, position, speed, streaming, tier,
 * pixel ratio, switched-off features, the scene being applied).
 *
 * Code anywhere may report an event with `hitchEvent()`; it costs nothing while no debug
 * session records (production without ?debug).
 */

export interface HitchEvent {
  kind: string;
  detail: string;
  ms: number;
}

export interface HitchContext {
  mover: string;
  pos: [number, number, number];
  speedKmh: number;
  streaming: boolean;
  tier: string;
  dpr: number;
  features: string;
  scene: string;
  phase: string;
  calls: number;
  triangles: number;
  /** Streaming scheduler: jobs queued, and the frame's streaming ms against its budget. */
  stream: string;
}

export interface HitchRecord {
  /** ms since the page started (performance.now()) */
  t: number;
  frame: number;
  /** time since the previous frame started */
  ms: number;
  /** JavaScript time of the frame itself (game update and draw submission) */
  jsMs: number;
  /** median frame time of the 60 frames before */
  medianMs: number;
  cause: string;
  sections: Array<[string, number]>;
  events: HitchEvent[];
  programs: number;
  textures: number;
  geometries: number;
  longTasks: number[];
  ctx: HitchContext;
}

let recorder: HitchRecorder | null = null;

/** Reports something the world did (a tile built, a chunk mounted...) for the next frame's record. */
export function hitchEvent(kind: string, detail: string, ms = 0): HitchEvent | null {
  return recorder?.event(kind, detail, ms) ?? null;
}

/** Adds `ms` to a named section of the current frame (used by the timing wrappers in gameFeatures.ts). */
export function hitchSection(name: string, ms: number): void {
  recorder?.section(name, ms);
}

const round = (v: number, d = 1): number => Math.round(v * 10 ** d) / 10 ** d;

export class HitchRecorder {
  thresholdMs = 50;
  readonly maxRecords = 1500;
  private records: HitchRecord[] = [];
  private frames = 0;
  private since = performance.now();
  private start = 0;
  private prevJsMs = 0;
  private readonly prevGpu = { programs: 0, textures: 0, geometries: 0 };
  private recent = new Float32Array(60);
  private recentN = 0;
  private recentAt = 0;
  private pendingEvents: HitchEvent[] = [];
  private pendingTasks: number[] = [];
  private sectionNow = new Map<string, number>();
  private sectionPrev = new Map<string, number>();
  /** Sum of every section over all frames since reset, for the per-frame average in the summary. */
  private readonly sectionTotal = new Map<string, number>();
  private readonly sectionMax = new Map<string, number>();
  private intervals: number[] = [];
  private last = { programs: 0, textures: 0, geometries: 0 };
  private dropped = 0;

  /** Frames spent behind a jump's veil (nothing drawn: not counted in the frame times). */
  private masked = { frames: 0, ms: 0, long: 0 };
  private prevPhase = 'play';

  constructor(
    private readonly gpu: () => { programs: number; textures: number; geometries: number },
    private readonly context: () => HitchContext,
    private readonly phase: () => string = () => 'play'
  ) {
    recorder = this;
    this.last = gpu();
    try {
      // Entries reach the callback late (after the frame that is judged), so judge() also
      // takes the ones still queued (takeRecords)
      this.taskObserver = new PerformanceObserver((list) => this.noteTasks(list.getEntries()));
      this.taskObserver.observe({ type: 'longtask', buffered: false });
    } catch {
      // no Long Tasks API (Safari, Firefox): hitches still record, without this field
    }
  }

  private taskObserver: PerformanceObserver | null = null;

  private noteTasks(entries: PerformanceEntryList): void {
    for (const e of entries) this.pendingTasks.push(round(e.duration));
  }

  event(kind: string, detail: string, ms: number): HitchEvent | null {
    if (this.pendingEvents.length >= 64) return null;
    const e = { kind, detail, ms: round(ms) };
    this.pendingEvents.push(e);
    return e;
  }

  /**
   * A texture reached the GPU for the first time (see installTextureUploadTracker). Kept for
   * the summary's `textureUploads` when the frame it happened in is drawn (not behind a jump's
   * veil), whether or not that frame became a hitch: a first upload in a drawn frame is a
   * texture nobody warmed.
   */
  textureUpload(detail: string, inDraw: boolean): { detail: string; ms: number } {
    const phase = this.phase();
    const u = { t: round(performance.now(), 0), frame: this.frames, phase, detail, ms: 0, pos: [0, 0] as [number, number], inDraw };
    const c = this.context();
    u.pos = [c.pos[0], c.pos[2]];
    if (phase !== 'mask') {
      if (this.uploads.length < 2000) this.uploads.push(u);
    } else this.maskedUploads++;
    return u;
  }

  private uploads: Array<{ t: number; frame: number; phase: string; detail: string; ms: number; pos: [number, number]; inDraw: boolean }> = [];
  private maskedUploads = 0;

  section(name: string, ms: number): void {
    this.sectionNow.set(name, (this.sectionNow.get(name) ?? 0) + ms);
  }

  /**
   * A frame begins. The time since the previous one began is that frame's work plus whatever
   * ran between the two (fetch callbacks, garbage collection, a stalled GPU): it is judged
   * here, against the previous frame's JavaScript, sections and uploads and every event since
   * it began.
   */
  frameStart(): void {
    const now = performance.now();
    if (this.start) this.judge(now - this.start);
    this.start = now;
    this.pendingEvents = [];
    this.pendingTasks = [];
  }

  /** The frame's work is done (after its draw calls): keep its numbers for frameStart() to judge. */
  frameEnd(): void {
    this.prevJsMs = performance.now() - this.start;
    this.prevPhase = this.phase();
    this.frames++;
    for (const [k, v] of this.sectionNow) {
      this.sectionTotal.set(k, (this.sectionTotal.get(k) ?? 0) + v);
      if (v > (this.sectionMax.get(k) ?? 0)) this.sectionMax.set(k, v);
    }
    const swap = this.sectionPrev;
    this.sectionPrev = this.sectionNow;
    this.sectionNow = swap;
    this.sectionNow.clear();
    const gpu = this.gpu();
    this.prevGpu.programs = gpu.programs - this.last.programs;
    this.prevGpu.textures = gpu.textures - this.last.textures;
    this.prevGpu.geometries = gpu.geometries - this.last.geometries;
    this.last = gpu;
  }

  private judge(interval: number): void {
    if (this.taskObserver) this.noteTasks(this.taskObserver.takeRecords());
    if (this.prevPhase === 'mask') {
      // Behind a jump's veil nothing is drawn: the frozen frame cannot stutter
      this.masked.frames++;
      this.masked.ms += interval;
      if (interval > this.thresholdMs) this.masked.long++;
      return;
    }
    if (this.intervals.length < 200000) this.intervals.push(interval);
    const sorted = Array.from(this.recent.subarray(0, this.recentN)).sort((a, b) => a - b);
    const median = sorted.length ? sorted[sorted.length >> 1] : interval;
    if (interval > this.thresholdMs && interval > median * 1.8 && this.recentN >= 10) {
      const sections = [...this.sectionPrev.entries()].filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, round(v)] as [string, number]);
      const rec: HitchRecord = {
        t: round(this.start, 0),
        frame: this.frames,
        ms: round(interval),
        jsMs: round(this.prevJsMs),
        medianMs: round(median),
        cause: '',
        sections,
        events: this.pendingEvents,
        programs: this.prevGpu.programs,
        textures: this.prevGpu.textures,
        geometries: this.prevGpu.geometries,
        longTasks: this.pendingTasks,
        ctx: this.context(),
      };
      rec.cause = classify(rec);
      if (this.records.length >= this.maxRecords) {
        this.records.shift();
        this.dropped++;
      }
      this.records.push(rec);
    }
    this.recent[this.recentAt++ % this.recent.length] = interval;
    this.recentN = Math.min(this.recent.length, this.recentN + 1);
  }

  reset(): void {
    this.records = [];
    this.intervals = [];
    this.masked = { frames: 0, ms: 0, long: 0 };
    this.uploads = [];
    this.maskedUploads = 0;
    this.frames = 0;
    this.dropped = 0;
    this.since = performance.now();
    this.sectionTotal.clear();
    this.sectionMax.clear();
  }

  get list(): readonly HitchRecord[] {
    return this.records;
  }

  /**
   * Counts, frame-time percentiles, hitches by cause and by phase ('play', or 'apply' while
   * `__vv.apply()` moved the player and the world streamed in), average and worst time of every
   * section, and the worst hitches. `phase` keeps only that phase's hitches in byCause / worst.
   */
  summary(top = 12, phase?: string) {
    const iv = [...this.intervals].sort((a, b) => a - b);
    const pct = (p: number): number => (iv.length ? round(iv[Math.min(iv.length - 1, Math.floor(iv.length * p))]) : 0);
    const records = phase ? this.records.filter((r) => r.ctx.phase === phase) : this.records;
    const byCause: Record<string, { count: number; totalMs: number; maxMs: number }> = {};
    const byPhase: Record<string, number> = {};
    for (const r of this.records) byPhase[r.ctx.phase] = (byPhase[r.ctx.phase] ?? 0) + 1;
    for (const r of records) {
      const c = (byCause[r.cause] ??= { count: 0, totalMs: 0, maxMs: 0 });
      c.count++;
      c.totalMs = round(c.totalMs + r.ms);
      c.maxMs = Math.max(c.maxMs, r.ms);
    }
    const sections = [...this.sectionTotal.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ name: k, avgMs: round(v / Math.max(1, this.frames), 2), maxMs: round(this.sectionMax.get(k) ?? 0) }));
    return {
      seconds: round((performance.now() - this.since) / 1000),
      frames: this.frames,
      thresholdMs: this.thresholdMs,
      frameMs: { p50: pct(0.5), p90: pct(0.9), p99: pct(0.99), max: pct(1) },
      over: { '33ms': iv.filter((v) => v > 33.4).length, '50ms': iv.filter((v) => v > 50).length, '100ms': iv.filter((v) => v > 100).length, '250ms': iv.filter((v) => v > 250).length },
      hitches: this.records.length,
      dropped: this.dropped,
      masked: { frames: this.masked.frames, seconds: round(this.masked.ms / 1000, 2), over50ms: this.masked.long, textureUploads: this.maskedUploads },
      /**
       * Textures uploaded to the GPU for the first time in a drawn frame (phase other than
       * 'mask'): "[<object> / <material>]" when a draw call uploaded it (nobody warmed it),
       * "[outside a draw]" when code did (renderer.initTexture() in a streaming job).
       */
      textureUploads: this.uploads.map((u) => `${u.phase} frame ${u.frame} @${u.pos[0]},${u.pos[1]}: ${u.detail} ${round(u.ms)} ms`),
      /** How many of textureUploads a draw call made (cold textures met on screen). */
      textureUploadsInDraw: this.uploads.filter((u) => u.inDraw).length,
      byPhase,
      byCause: Object.fromEntries(Object.entries(byCause).sort((a, b) => b[1].totalMs - a[1].totalMs)),
      sections,
      worst: [...records].sort((a, b) => b.ms - a.ms).slice(0, top).map(brief),
    };
  }
}

/** One line per hitch, for the summary and for shot.mjs. */
export function brief(r: HitchRecord): string {
  const parts = [`${r.ms} ms (js ${r.jsMs}, median ${r.medianMs})`, r.cause, `@${Math.round(r.t)} ms frame ${r.frame}`, `${r.ctx.mover} ${r.ctx.pos[0]},${r.ctx.pos[2]} ${r.ctx.speedKmh} km/h`];
  if (r.ctx.phase !== 'play') parts.push(`[${r.ctx.phase}]`);
  if (r.ctx.stream) parts.push(`stream ${r.ctx.stream}`);
  if (r.sections.length) parts.push(r.sections.map(([k, v]) => `${k} ${v}`).join(' '));
  if (r.events.length) parts.push(r.events.map((e) => `${e.kind} ${e.detail}${e.ms ? ` ${e.ms}ms` : ''}`).join('; '));
  if (r.programs > 0) parts.push(`+${r.programs} programs`);
  if (r.textures > 0) parts.push(`+${r.textures} textures`);
  if (r.longTasks.length) parts.push(`long tasks ${r.longTasks.join('/')} ms`);
  return parts.join('  |  ');
}

/**
 * Best guess at why the frame was long, most specific first: something the world built in it,
 * a shader compiled, a texture uploaded, then the section of the frame's JavaScript that took
 * longest, and if the frame's own JavaScript was short, work between frames (a long task: a
 * fetch callback, garbage collection) or the GPU.
 */
function classify(r: HitchRecord): string {
  // The debug API's own work (an autopilot sampling its route): not the game's hitch
  if (r.events.some((e) => e.kind === 'debug' && e.ms >= r.ms * 0.3)) return 'debug-tool';
  const built = r.events.filter((e) => e.kind === 'chunk' || e.kind === 'tile' || e.kind === 'scenery');
  if (built.length) {
    const worst = built.reduce((a, b) => (b.ms > a.ms ? b : a));
    if (worst.ms >= r.ms * 0.3) return `${worst.kind}-build`;
  }
  if (r.programs > 0) return 'shader-compile';
  if (r.textures > 0) return 'texture-upload';
  if (r.jsMs >= r.ms * 0.5) {
    const top = r.sections[0];
    return top && top[1] >= r.jsMs * 0.35 ? `js:${top[0]}` : 'js:other';
  }
  if (r.longTasks.some((d) => d >= r.ms * 0.4)) return 'long-task';
  // A small streaming slice can coincide with a long gap between frames.
  // Only attribute the hitch to building when it meets the threshold above.
  if (r.geometries > 0) return 'geometry-upload';
  return 'gpu-or-idle';
}

/**
 * Names every texture upload. three.js does not say which texture it uploads, so this wraps
 * the renderer's texture-state calls (texImage2D, texStorage2D, ...) and its property lookup
 * (the texture three is working on) and draw call (the object and material being drawn). The
 * first allocation of a texture becomes a `texture` hitch event ("<name or source> <w>x<h>
 * [<object> / <material>]") with the ms of its upload calls, and an entry in the summary's
 * `textureUploads` when the frame is drawn; a re-upload of a known texture over 1 ms becomes a
 * `texture-update` event. Installed by the debug API only.
 */
export function installTextureUploadTracker(renderer: {
  properties: unknown;
  state: unknown;
  renderBufferDirect: (...args: never[]) => unknown;
}): void {
  type Tex = { isTexture?: boolean; isRenderTargetTexture?: boolean; isCubeTexture?: boolean; name: string; image: unknown; constructor: { name: string } };
  type Named = { name?: string; type?: string; parent?: Named | null };
  const props = renderer.properties as { get: (o: object) => unknown };
  const state = renderer.state as Record<string, (...args: unknown[]) => unknown>;
  let current: Tex | null = null;
  let drawObj: Named | null = null;
  let drawMat: Named | null = null;
  const seen = new WeakSet<object>();
  const live = new WeakMap<object, { ms: number }>();

  const getProp = props.get.bind(props);
  props.get = (o: object) => {
    if ((o as Tex).isTexture) current = o as Tex;
    return getProp(o);
  };
  const draw = renderer.renderBufferDirect as unknown as (this: unknown, ...a: unknown[]) => unknown;
  (renderer as unknown as { renderBufferDirect: unknown }).renderBufferDirect = function (this: unknown, ...a: unknown[]) {
    drawObj = a[4] as Named;
    drawMat = a[3] as Named;
    try {
      return draw.apply(this, a);
    } finally {
      drawObj = null;
      drawMat = null;
    }
  };

  /** The object's name, or its type, then up to two named ancestors: "Mesh < bus-stop < chunk 3_-2". */
  const ownerName = (o: Named | null): string => {
    const names = [o?.name || o?.type || '?'];
    for (let n = o?.parent ?? null; n && names.length < 3; n = n.parent ?? null) if (n.name) names.push(n.name);
    return names.join(' < ');
  };
  const describe = (t: Tex): string => {
    const img = (Array.isArray(t.image) ? t.image[0] : t.image) as { width?: number; height?: number; currentSrc?: string; src?: string; data?: unknown } | null;
    let src = '';
    const url = img?.currentSrc || img?.src;
    if (url) src = url.startsWith('data:') ? 'data-url' : url.split('/').pop()!.split('?')[0];
    else if (t.isRenderTargetTexture) src = 'render-target';
    else if (img && 'data' in img) src = 'data';
    else if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) src = 'canvas';
    else if (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas) src = 'offscreen-canvas';
    else if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) src = 'bitmap';
    const label = [t.name, src].filter(Boolean).join(' ') || t.constructor.name;
    const where = drawObj ? `${ownerName(drawObj)} / ${drawMat?.name || drawMat?.type || '?'}` : 'outside a draw';
    return `${label}${t.isCubeTexture ? ' cube' : ''} ${img?.width ?? 0}x${img?.height ?? 0} [${where}]`;
  };

  const ALLOC = ['texImage2D', 'texStorage2D', 'texImage3D', 'texStorage3D', 'compressedTexImage2D', 'compressedTexImage3D'];
  const DATA = ['texSubImage2D', 'texSubImage3D', 'compressedTexSubImage2D', 'compressedTexSubImage3D'];
  for (const fn of [...ALLOC, ...DATA]) {
    const orig = state[fn];
    if (typeof orig !== 'function') continue;
    const alloc = ALLOC.includes(fn);
    state[fn] = (...args: unknown[]) => {
      const t0 = performance.now();
      const res = orig(...args);
      const ms = performance.now() - t0;
      const tex = current;
      if (!tex) return res;
      if (alloc && !seen.has(tex)) {
        seen.add(tex);
        const detail = describe(tex);
        const ev = hitchEvent('texture', detail, ms);
        const up = recorder?.textureUpload(detail, drawObj !== null);
        const acc = { ms, ev, up };
        if (up) up.ms = ms;
        live.set(tex, acc);
        // The rest of this upload (mip levels, sub-images) lands in the same task
        queueMicrotask(() => live.delete(tex));
        return res;
      }
      const acc = live.get(tex) as { ms: number; ev: HitchEvent | null; up?: { ms: number } } | undefined;
      if (acc) {
        acc.ms += ms;
        if (acc.ev) acc.ev.ms = round(acc.ms);
        if (acc.up) acc.up.ms = acc.ms;
      } else if (ms >= 1) {
        hitchEvent('texture-update', describe(tex), ms);
      }
      return res;
    };
  }
}
