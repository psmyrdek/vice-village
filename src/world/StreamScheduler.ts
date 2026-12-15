import { hitchEvent } from '../debug/hitches';
import { QUALITY } from '../quality';

/**
 * One scheduler for everything the world builds while the game runs: streamed terrain tiles at
 * each level of detail, the content of outer-basin chunks, the MTB trails' scenery. Each build
 * is a job: a generator that does a slice of the work per `next()` (a few rows of a tile, one
 * road of a chunk, a batch of trees) and keeps its place in between, so a frame's budget is
 * checked inside a job, not only between jobs.
 *
 * Order: the job whose area is nearest to where the mover is going. The distance is the
 * average of the distance from the mover and from a point ahead of it (its velocity times
 * `LEAD_S`, at most `LEAD_MAX` m), so at speed the area ahead comes first and what is behind
 * waits. Ties go to the coarser work (`rank`).
 *
 * Budget: `QUALITY.streamBudgetMs` a frame (smaller on the mobile tier), doubled while
 * something within the fog's reach is still waiting. A job marked `solid` (it brings colliders
 * or road surface) whose area the mover is about to reach is finished in the same frame,
 * whatever it costs (`forced` in the report): a long frame is better than driving through a
 * house that is not solid yet.
 *
 * `runFor(ms)` runs the queue at a large budget (the loading screen, and the view masked
 * during a map jump: see Relocation in main.ts).
 *
 * Terrain heights stay on the main thread (not measured against a worker): a worker would
 * have to load the elevation, river, shoreline and road-bed data again and keep runtime
 * registrations (streamed roads, raised strips) in step, and sliced, a tile costs at most a
 * few ms a frame.
 */

export type JobStep = Generator<unknown, void, unknown>;

export interface StreamJob {
  /** Unique; adding a job with an id that is queued replaces the old one (cancelling it). */
  id: string;
  /** What it builds: 'tile:high', 'tile:mid', 'tile:far', 'chunk', 'trails:...'. */
  kind: string;
  /** Hitch event kind its slices are reported as ('tile', 'chunk', 'scenery'). */
  event: 'tile' | 'chunk' | 'scenery';
  /** The area it serves (world metres): its distance is measured to this rectangle. */
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  /** Brings colliders or road surface: finished at once when the mover is about to reach it. */
  solid?: boolean;
  /** Smaller first among jobs at the same distance (coarse before fine). */
  rank?: number;
  /** Metres added to the distance (positive: later). */
  bias?: number;
  /** Starts the work. Each `next()` should cost well under a millisecond on a phone. */
  start: () => JobStep;
  /** Called when the job is dropped before it finished (dispose what it built so far). */
  cancel?: () => void;
}

interface Entry {
  job: StreamJob;
  it: JobStep | null;
  prio: number;
  near: number;
  addedAt: number;
  spentMs: number;
  slices: number;
}

interface KindStats {
  done: number;
  ms: number;
  maxSliceMs: number;
  maxJobMs: number;
}

const LEAD_S = 5;
const LEAD_MAX = 450;
/** A solid job this close to the mover (plus 2 s of travel) is finished at once. */
const SOLID_REACH = 140;

function rectDist(job: StreamJob, x: number, z: number): number {
  const dx = Math.max(job.minX - x, 0, x - job.maxX);
  const dz = Math.max(job.minZ - z, 0, z - job.maxZ);
  return Math.hypot(dx, dz);
}

export class StreamScheduler {
  private readonly queue = new Map<string, Entry>();
  /** Per-frame budget in ms (QUALITY tier); `__vv.stream({ budget })` overrides it. */
  budgetMs = QUALITY.streamBudgetMs;
  /** Fog reach (m): a job nearer than this is about to be visible, so the budget doubles. */
  fogReach = 620;
  private mx = 0;
  private mz = 0;
  private vx = 0;
  private vz = 0;
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  private lastT = 0;
  private readonly kinds = new Map<string, KindStats>();
  private frames = 0;
  private usedTotal = 0;
  private usedMax = 0;
  private forced = 0;
  private lastUsed = 0;
  private lastBudget = 0;
  private overruns = 0;

  get moverX(): number {
    return this.mx;
  }

  get moverZ(): number {
    return this.mz;
  }

  /** Jobs waiting or under way. */
  get size(): number {
    return this.queue.size;
  }

  has(id: string): boolean {
    return this.queue.has(id);
  }

  kindOf(id: string): string | null {
    return this.queue.get(id)?.job.kind ?? null;
  }

  add(job: StreamJob): void {
    const old = this.queue.get(job.id);
    if (old) this.drop(old);
    this.queue.set(job.id, { job, it: null, prio: 0, near: 0, addedAt: performance.now(), spentMs: 0, slices: 0 });
  }

  cancel(id: string): void {
    const e = this.queue.get(id);
    if (e) this.drop(e);
  }

  /** Cancels every job whose id passes `test`. */
  cancelWhere(test: (job: StreamJob) => boolean): void {
    for (const e of [...this.queue.values()]) if (test(e.job)) this.drop(e);
  }

  private drop(e: Entry): void {
    this.queue.delete(e.job.id);
    try {
      e.it?.return(undefined);
    } finally {
      e.job.cancel?.();
    }
  }

  /** Runs one job to its end now (a collider is needed this frame, or a debug check). */
  finish(id: string): void {
    const e = this.queue.get(id);
    if (!e) return;
    this.forced++;
    this.step(e, Infinity, ' (forced)');
  }

  /** Runs every job that passes `test` to its end now. */
  finishWhere(test: (job: StreamJob) => boolean): void {
    for (const e of [...this.queue.values()]) if (test(e.job) && this.queue.has(e.job.id)) this.finish(e.job.id);
  }

  /** Jobs whose area lies within `r` m of (x, z) (what a masked jump waits for). */
  pendingWithin(x: number, z: number, r: number, test?: (job: StreamJob) => boolean): number {
    let n = 0;
    for (const e of this.queue.values()) if (rectDist(e.job, x, z) <= r && (!test || test(e.job))) n++;
    return n;
  }

  /** Where the mover is; its velocity is taken from the change since the last call. */
  setMover(x: number, z: number): void {
    const now = performance.now();
    const dt = (now - this.lastT) / 1000;
    const jump = Math.hypot(x - this.lastX, z - this.lastZ);
    if (!Number.isFinite(jump) || jump > 120 || dt <= 0 || dt > 1) {
      // First call, a jump or a pause: no velocity to speak of
      this.vx = 0;
      this.vz = 0;
    } else if (dt > 0.001) {
      const k = Math.min(1, dt * 4);
      this.vx += ((x - this.lastX) / dt - this.vx) * k;
      this.vz += ((z - this.lastZ) / dt - this.vz) * k;
    }
    this.lastX = x;
    this.lastZ = z;
    this.lastT = now;
    this.mx = x;
    this.mz = z;
  }

  /** The point the mover will be at in a few seconds (at most LEAD_MAX m ahead). */
  lookAhead(): { x: number; z: number; speed: number } {
    const speed = Math.hypot(this.vx, this.vz);
    const lead = Math.min(LEAD_MAX, speed * LEAD_S);
    const k = speed > 0.5 ? lead / speed : 0;
    return { x: this.mx + this.vx * k, z: this.mz + this.vz * k, speed };
  }

  private prioritise(): Entry[] {
    const ahead = this.lookAhead();
    const list = [...this.queue.values()];
    for (const e of list) {
      e.near = rectDist(e.job, this.mx, this.mz);
      const far = rectDist(e.job, ahead.x, ahead.z);
      e.prio = (e.near + far) * 0.5 + (e.job.bias ?? 0) + (e.job.rank ?? 0) * 0.01;
    }
    list.sort((a, b) => a.prio - b.prio);
    return list;
  }

  /**
   * The frame's share: forced solid jobs first, then the queue in order until the budget is
   * spent (`budgetMs` given: a masked view or the loading screen, everything else waits).
   */
  run(budgetMs?: number): void {
    const t0 = performance.now();
    if (this.queue.size === 0) {
      this.noteFrame(0, budgetMs ?? this.budgetMs);
      return;
    }
    const list = this.prioritise();
    const speed = this.lookAhead().speed;
    // Solid work the mover is about to reach: no budget (not with a budget given: the loading
    // screen or a masked jump, where the movers are held)
    if (budgetMs === undefined) {
      const reach = SOLID_REACH + speed * 2;
      for (const e of list) {
        if (e.job.solid && e.near <= reach && this.queue.has(e.job.id)) this.finish(e.job.id);
      }
    }
    let budget = budgetMs ?? this.budgetMs;
    if (budgetMs === undefined && list.some((e) => this.queue.has(e.job.id) && e.near < this.fogReach)) budget *= 2;
    const deadline = t0 + budget;
    for (const e of list) {
      if (performance.now() >= deadline) break;
      if (!this.queue.has(e.job.id)) continue;
      this.step(e, deadline);
    }
    const used = performance.now() - t0;
    if (used > budget + 4) this.overruns++;
    this.noteFrame(used, budget);
  }

  /** Runs the queue for up to `ms` (one long slice: the loading screen). Returns the jobs left. */
  runFor(ms: number): number {
    this.run(ms);
    return this.queue.size;
  }

  private step(e: Entry, deadline: number, note = ''): void {
    const t0 = performance.now();
    let maxSlice = 0;
    let done = false;
    if (!e.it) e.it = e.job.start();
    for (;;) {
      const s0 = performance.now();
      const r = e.it.next();
      const s1 = performance.now();
      maxSlice = Math.max(maxSlice, s1 - s0);
      e.slices++;
      if (r.done) {
        done = true;
        break;
      }
      if (s1 >= deadline) break;
    }
    const ms = performance.now() - t0;
    e.spentMs += ms;
    const st = this.stats(e.job.kind);
    st.ms += ms;
    st.maxSliceMs = Math.max(st.maxSliceMs, maxSlice);
    if (done) {
      this.queue.delete(e.job.id);
      st.done++;
      st.maxJobMs = Math.max(st.maxJobMs, e.spentMs);
    }
    if (ms >= 0.5) hitchEvent(e.job.event, `${e.job.id}${done ? '' : ' (part)'}${note}`, ms);
  }

  private stats(kind: string): KindStats {
    let s = this.kinds.get(kind);
    if (!s) this.kinds.set(kind, (s = { done: 0, ms: 0, maxSliceMs: 0, maxJobMs: 0 }));
    return s;
  }

  private noteFrame(used: number, budget: number): void {
    this.frames++;
    this.usedTotal += used;
    this.usedMax = Math.max(this.usedMax, used);
    this.lastUsed = used;
    this.lastBudget = budget;
  }

  /** One line for hitch records: queue length and the frame's streaming time against its budget. */
  get brief(): string {
    return `${this.queue.size} jobs, ${this.lastUsed.toFixed(1)}/${this.lastBudget.toFixed(1)} ms`;
  }

  /** Debug report (`__vv.stream()`): the queue by kind, budget use, finished jobs by kind. */
  report(reset = false) {
    const byKind: Record<string, number> = {};
    for (const e of this.queue.values()) byKind[e.job.kind] = (byKind[e.job.kind] ?? 0) + 1;
    const r1 = (v: number): number => Math.round(v * 10) / 10;
    const ahead = this.lookAhead();
    const out = {
      queue: this.queue.size,
      queued: byKind,
      next: this.prioritise().slice(0, 6).map((e) => `${e.job.kind} ${e.job.id} @${Math.round(e.prio)} m${e.it ? ' (started)' : ''}`),
      budgetMs: this.budgetMs,
      frames: this.frames,
      usedMs: { avg: r1(this.usedTotal / Math.max(1, this.frames)), max: r1(this.usedMax), last: r1(this.lastUsed) },
      overruns: this.overruns,
      forced: this.forced,
      speed: r1(ahead.speed),
      lookAhead: [Math.round(ahead.x), Math.round(ahead.z)],
      done: Object.fromEntries([...this.kinds.entries()].map(([k, s]) => [k, { done: s.done, ms: r1(s.ms), maxSliceMs: r1(s.maxSliceMs), maxJobMs: r1(s.maxJobMs) }])),
    };
    if (reset) {
      this.kinds.clear();
      this.frames = 0;
      this.usedTotal = 0;
      this.usedMax = 0;
      this.forced = 0;
      this.overruns = 0;
    }
    return out;
  }
}
