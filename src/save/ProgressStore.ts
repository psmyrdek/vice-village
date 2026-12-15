/**
 * The one client-side save: everything the player has earned, in one versioned JSON document
 * under one localStorage key. No backend, no cookies, no network.
 *
 * - Loaded once at boot. Older formats are migrated step by step (MIGRATIONS); the saves of
 *   rounds before this one (`vv.discoveries.v1`, `vv.runs.v2`, `vv.runs.v1`) are imported once
 *   and their keys removed only after the new document has been written.
 * - Written debounced (DEBOUNCE_MS after a change), at a slow rate for counters that tick while
 *   moving (STATS_FLUSH_MS), and at once when the page is hidden or closed. Never per frame.
 * - Storage that is missing or throws (private mode, quota): the session keeps everything in
 *   memory and the game plays on.
 * - Corrupt JSON: the raw text is kept under CORRUPT_KEY and a fresh save starts.
 * - A save from a newer version: read for what this version understands, never written over.
 * - Ids this version does not know (removed content) stay in the document untouched.
 * - Two tabs: every write first reads the stored document and merges, and a `storage` event
 *   from the other tab merges into this one. Merging takes the union of what was earned (the
 *   earliest time), the best of times, the largest of maxima; counters add this tab's own
 *   increments on top of the stored total, so no tab's distance is lost or counted twice.
 */

export const SAVE_KEY = 'vv.save';
export const CORRUPT_KEY = 'vv.save.corrupt';
export const SAVE_VERSION = 1;

/** Saves of earlier rounds, imported into the first document. */
export const LEGACY_KEYS = { discoveries: 'vv.discoveries.v1', runs: 'vv.runs.v2', runsV1: 'vv.runs.v1' } as const;
/** Round 3's runs had other routes: their times are dropped, the medal points they made stay. */
const LEGACY_V1_MEDALS: Record<string, readonly [number, number, number]> = {
  zywiec: [150, 185, 240],
  przystanek: [130, 155, 195],
  boisko: [145, 175, 220],
  pomost: [95, 115, 145],
  zapora: [225, 265, 330],
};
/** `vv.runs.v2` stored the paint as an index into this list (CAR_PAINTS as it was then). */
const LEGACY_PAINT_IDS = ['bayside', 'czerwien', 'biel', 'zielen', 'pomarancz', 'czern', 'zloto'];

const DEBOUNCE_MS = 1500;
const STATS_FLUSH_MS = 20000;

export type SavedVehicle = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';
const SAVED_VEHICLES = new Set<string>(['car', 'roadbike', 'mtb', 'foot', 'boat']);

export interface SavedPose {
  x: number;
  z: number;
  heading: number;
}

export interface SavedSession {
  /** Where the vehicles nobody is in were left (one that is missing stands at its usual place). */
  parked?: Partial<Record<SavedVehicle, SavedPose>>;
  vehicle: SavedVehicle;
  x: number;
  z: number;
  heading: number;
  at: number;
}

export interface SaveDoc {
  v: number;
  /** Odkrycia: place id -> who found it and when (ms). */
  discoveries: Record<string, { mover: string; at: number }>;
  /** Best finishes per route revision on the latest local calendar day. */
  cup: { day: number; best: Record<string, number> };
  loops: Record<string, number>;
  /** Odcinki record and its splits, route revision and lifetime medal points. */
  runs: { splits: Record<string, number[]>; best: Record<string, number>; rev: Record<string, string>; earned: number };
  /** The car's paint (CAR_PAINTS id) and when it was chosen (the later choice wins a merge). */
  paint: { id: string; at: number };
  /** Achievement id -> when it was earned (ms). */
  achievements: Record<string, number>;
  /** Cumulative stats. Keys starting with `max.` are maxima, the rest are counters. */
  stats: Record<string, number>;
  /** Last active vehicle & world position so reloads resume where the player left off. */
  session?: SavedSession;
  /** Anything else a newer version wrote is carried along. */
  [key: string]: unknown;
}

export interface SaveStatus {
  /** localStorage could be read at boot. */
  available: boolean;
  /** The stored save was written by a newer version: this session never writes it. */
  readOnly: boolean;
  newerVersion: number | null;
  /** The stored save could not be parsed; its text was kept under CORRUPT_KEY. */
  corrupt: boolean;
  /** Keys of earlier saves imported at boot. */
  migratedFrom: string[];
  /** Runs whose round-3 times were dropped by the import. */
  legacyDroppedRuns: string[];
  /** Whether the last write reached storage. */
  lastWriteOk: boolean | null;
  writes: number;
  merges: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function freshDoc(): SaveDoc {
  return { v: SAVE_VERSION, discoveries: {}, cup: { day: 0, best: {} }, loops: {}, runs: { splits: {}, best: {}, rev: {}, earned: 0 }, paint: { id: 'bayside', at: 0 }, achievements: {}, stats: {} };
}

/** Keeps the fields this version understands with the right types; unknown fields stay as they are. */
function sanitize(raw: Record<string, unknown>): SaveDoc {
  const doc: SaveDoc = { ...raw, ...freshDoc() };
  doc.v = finite(raw.v) ? raw.v : SAVE_VERSION;
  if (isObj(raw.discoveries)) {
    for (const [id, d] of Object.entries(raw.discoveries)) {
      if (isObj(d) && finite(d.at)) doc.discoveries[id] = { mover: typeof d.mover === 'string' ? d.mover : 'car', at: d.at };
    }
  }
  if (isObj(raw.cup) && finite(raw.cup.day) && isObj(raw.cup.best)) {
    doc.cup.day = raw.cup.day;
    for (const [id,t] of Object.entries(raw.cup.best)) if (finite(t) && t > 0) doc.cup.best[id] = t;
  }
  if (isObj(raw.loops)) for (const [id,t] of Object.entries(raw.loops)) if (finite(t) && t > 0) doc.loops[id] = t;
  if (isObj(raw.runs)) {
    const r = raw.runs;
    if (isObj(r.best)) for (const [id, t] of Object.entries(r.best)) if (finite(t) && t > 0) doc.runs.best[id] = t;
    if (isObj(r.rev)) for (const [id, rev] of Object.entries(r.rev)) if (typeof rev === 'string') doc.runs.rev[id] = rev;
    if (isObj(r.splits)) for (const [id, times] of Object.entries(r.splits)) {
      if (Array.isArray(times) && times.every((t,i) => finite(t) && t >= 0 && t <= doc.runs.best[id] && (!i || t >= times[i-1]))) {
        doc.runs.splits[id] = times;
      }
    }
    doc.runs.earned = finite(r.earned) ? Math.max(0, Math.floor(r.earned)) : 0;
  }
  if (isObj(raw.paint) && typeof raw.paint.id === 'string') doc.paint = { id: raw.paint.id, at: finite(raw.paint.at) ? raw.paint.at : 0 };
  if (isObj(raw.achievements)) for (const [id, at] of Object.entries(raw.achievements)) if (finite(at)) doc.achievements[id] = at;
  if (isObj(raw.stats)) for (const [k, n] of Object.entries(raw.stats)) if (finite(n) && n >= 0) doc.stats[k] = n;
  if (
    isObj(raw.session) &&
    typeof raw.session.vehicle === 'string' &&
    SAVED_VEHICLES.has(raw.session.vehicle) &&
    finite(raw.session.x) &&
    finite(raw.session.z) &&
    finite(raw.session.heading)
  ) {
    doc.session = {
      vehicle: raw.session.vehicle as SavedVehicle,
      x: raw.session.x,
      z: raw.session.z,
      heading: raw.session.heading,
      at: finite(raw.session.at) ? raw.session.at : 0,
    };
    if (isObj(raw.session.parked)) {
      const parked: SavedSession['parked'] = {};
      for (const [id, p] of Object.entries(raw.session.parked)) {
        if (SAVED_VEHICLES.has(id) && isObj(p) && finite(p.x) && finite(p.z) && finite(p.heading)) parked[id as SavedVehicle] = { x: p.x, z: p.z, heading: p.heading };
      }
      doc.session.parked = parked;
    }
  } else {
    delete doc.session;
  }
  return doc;
}

/** Step migrations: MIGRATIONS[n] turns a version-n document into version n + 1. */
const MIGRATIONS: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> = {
  // (version 1 is the first: nothing to migrate yet)
};

function migrate(raw: Record<string, unknown>): Record<string, unknown> {
  let doc = raw;
  let v = finite(doc.v) ? doc.v : 1;
  while (v < SAVE_VERSION) {
    const step = MIGRATIONS[v];
    doc = step ? step(doc) : doc;
    v++;
    doc.v = v;
  }
  return doc;
}

/**
 * Merges `other` into `into` (both sanitized): union of discoveries and achievements (earliest
 * time), best time per run (a time on the same route revision competes; a time on another
 * revision only fills a gap), most medal points, the later paint choice, the larger of each stat.
 * Unknown top-level fields of `other` are carried over when `into` lacks them. Returns `into`.
 */
export function mergeDocs(into: SaveDoc, other: SaveDoc): SaveDoc {
  for (const [id, d] of Object.entries(other.discoveries)) {
    const mine = into.discoveries[id];
    if (!mine || d.at < mine.at) into.discoveries[id] = { mover: d.mover, at: d.at };
  }
  if (other.cup.day > into.cup.day) into.cup = { day: other.cup.day, best: {} };
  if (other.cup.day === into.cup.day) {
    for (const [id,t] of Object.entries(other.cup.best)) into.cup.best[id] = Math.min(t, into.cup.best[id] ?? Infinity);
  }
  for (const [id,t] of Object.entries(other.loops)) into.loops[id] = Math.min(t, into.loops[id] ?? Infinity);
  for (const [id, t] of Object.entries(other.runs.best)) {
    const mine = into.runs.best[id];
    const rev = other.runs.rev[id];
    if (mine === undefined || (rev === into.runs.rev[id] && t < mine)) {
      // The record and its splits are one attempt, even across tabs.
      if (other.runs.splits[id]) into.runs.splits[id] = other.runs.splits[id];
      else delete into.runs.splits[id];
      into.runs.best[id] = t;
      if (rev !== undefined) into.runs.rev[id] = rev;
    } else if (rev === into.runs.rev[id] && t === mine && !into.runs.splits[id] && other.runs.splits[id]) {
      into.runs.splits[id] = other.runs.splits[id];
    }
  }
  into.runs.earned = Math.max(into.runs.earned, other.runs.earned);
  if (other.paint.at > into.paint.at) into.paint = { id: other.paint.id, at: other.paint.at };
  for (const [id, at] of Object.entries(other.achievements)) {
    const mine = into.achievements[id];
    if (mine === undefined || at < mine) into.achievements[id] = at;
  }
  for (const [k, n] of Object.entries(other.stats)) if (!(k in into.stats) || n > into.stats[k]) into.stats[k] = n;
  if (other.session && (!into.session || other.session.at > into.session.at)) {
    into.session = { ...other.session };
  }
  for (const [k, v] of Object.entries(other)) if (!(k in into)) into[k] = v;
  return into;
}

/** Builds a document from the saves of earlier rounds (each read on its own: one bad key does not lose the others). */
function importLegacy(get: (key: string) => string | null, status: SaveStatus): SaveDoc {
  const doc = freshDoc();
  const read = (key: string): Record<string, unknown> | null => {
    const raw = get(key);
    if (raw === null) return null;
    status.migratedFrom.push(key);
    try {
      const v = JSON.parse(raw) as unknown;
      return isObj(v) ? v : null;
    } catch {
      console.warn(`Save: ${key} could not be read, skipped`);
      return null;
    }
  };
  const disc = read(LEGACY_KEYS.discoveries);
  if (disc) {
    for (const [id, d] of Object.entries(disc)) {
      if (isObj(d) && finite(d.at)) doc.discoveries[id] = { mover: typeof d.mover === 'string' ? d.mover : 'car', at: d.at };
    }
  }
  const runs = read(LEGACY_KEYS.runs);
  if (runs) {
    const best = isObj(runs.best) ? runs.best : {};
    const rev = isObj(runs.rev) ? runs.rev : {};
    for (const [id, t] of Object.entries(best)) {
      if (!finite(t) || !(t > 0)) continue;
      doc.runs.best[id] = t;
      if (typeof rev[id] === 'string') doc.runs.rev[id] = rev[id] as string;
    }
    doc.runs.earned = finite(runs.earned) ? Math.max(0, Math.floor(runs.earned)) : 0;
    const p = runs.paint;
    if (finite(p) && LEGACY_PAINT_IDS[p]) doc.paint = { id: LEGACY_PAINT_IDS[p], at: Date.now() };
  }
  // Round 3 (only read when round 4's save is not there, as round 4 did)
  const v1 = runs ? null : read(LEGACY_KEYS.runsV1);
  if (v1) {
    let points = 0;
    for (const [id, t] of Object.entries(isObj(v1.best) ? v1.best : {})) {
      const m = LEGACY_V1_MEDALS[id];
      if (!m || !finite(t) || !(t > 0)) continue;
      points += t <= m[0] ? 3 : t <= m[1] ? 2 : t <= m[2] ? 1 : 0;
      status.legacyDroppedRuns.push(id);
    }
    doc.runs.earned = Math.max(doc.runs.earned, points);
    const p = v1.paint;
    if (finite(p) && LEGACY_PAINT_IDS[p]) doc.paint = { id: LEGACY_PAINT_IDS[p], at: Date.now() };
  }
  return doc;
}

export class ProgressStore {
  public doc: SaveDoc = freshDoc();
  public readonly status: SaveStatus = {
    available: false, readOnly: false, newerVersion: null, corrupt: false, migratedFrom: [], legacyDroppedRuns: [], lastWriteOk: null, writes: 0, merges: 0,
  };
  /** Counter increments of this tab not yet written (added to the stored total on write). */
  private readonly pending: Record<string, number> = {};
  private pendingAny = false;
  private debounceTimer: number | null = null;
  private statsTimer: number | null = null;
  /** Debug: writes are held (a test seeds storage and reloads). */
  private suspended = false;
  private readonly listeners: Array<() => void> = [];
  /** Optional hook called right before flush() (e.g. pagehide/visibilitychange) to snapshot live state. */
  public onBeforeFlush?: () => void;

  constructor(private readonly key = SAVE_KEY) {
    this.load();
  }

  /** Called with no arguments after another tab's save was merged in. */
  public onExternalChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Listens for the page going away and for other tabs. Call once. */
  public install(): void {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush();
    });
    window.addEventListener('pagehide', () => this.flush());
    window.addEventListener('storage', (e) => {
      if (e.key !== this.key || e.storageArea !== this.storage()) return;
      this.mergeRaw(e.newValue);
    });
  }

  // ---- reading ------------------------------------------------------------------------------

  /** A stat: counters include this tab's increments not yet written. */
  public stat(key: string): number {
    return (this.doc.stats[key] ?? 0) + (this.pending[key] ?? 0);
  }

  // ---- changing -----------------------------------------------------------------------------

  /** Something in the document changed: written after DEBOUNCE_MS. */
  public markDirty(): void {
    if (this.debounceTimer !== null) return;
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.flush();
    }, DEBOUNCE_MS);
  }

  /** Adds to a counter (no allocation; written within STATS_FLUSH_MS or when the page hides). */
  public addStat(key: string, amount: number): void {
    if (!(amount > 0)) return;
    this.pending[key] = (this.pending[key] ?? 0) + amount;
    this.pendingAny = true;
    this.scheduleStats();
  }

  /** Raises a maximum. */
  public maxStat(key: string, value: number): void {
    if (!(value > (this.doc.stats[key] ?? 0))) return;
    this.doc.stats[key] = value;
    this.scheduleStats();
  }

  private scheduleStats(): void {
    if (this.statsTimer !== null) return;
    this.statsTimer = window.setTimeout(() => {
      this.statsTimer = null;
      this.flush();
    }, STATS_FLUSH_MS);
  }

  // ---- storage ------------------------------------------------------------------------------

  private storage(): Storage | null {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }

  private getItem(key: string): string | null {
    const s = this.storage();
    if (!s) throw new Error('no storage');
    return s.getItem(key);
  }

  /** Reads the stored document: null when there is none or it cannot be used for a merge. */
  private parse(raw: string | null): SaveDoc | null {
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw) as unknown;
      if (!isObj(v)) return null;
      if (finite(v.v) && v.v > SAVE_VERSION) return sanitize(v);
      return sanitize(migrate(v));
    } catch {
      return null;
    }
  }

  /** Boot: the stored document, migrated; or the earlier rounds' saves; or a fresh one. */
  private load(): void {
    const st = this.status;
    let raw: string | null;
    try {
      raw = this.getItem(this.key);
      st.available = true;
    } catch {
      console.warn('Save: storage unavailable, progress is kept for this session only');
      return;
    }
    if (raw !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = undefined;
      }
      if (isObj(parsed)) {
        if (finite(parsed.v) && parsed.v > SAVE_VERSION) {
          st.readOnly = true;
          st.newerVersion = parsed.v;
          console.warn(`Save: written by a newer version (${parsed.v}); read only this session`);
          this.doc = sanitize(parsed);
          return;
        }
        this.doc = sanitize(migrate(parsed));
        if (parsed.v !== SAVE_VERSION) this.flush();
        return;
      }
      // Not a save: keep the text where it can be recovered, then start afresh
      st.corrupt = true;
      console.warn(`Save: ${this.key} is not readable; kept under ${CORRUPT_KEY}`);
      try {
        this.storage()?.setItem(CORRUPT_KEY, raw);
      } catch {
        // nowhere to keep it: the next write replaces it
      }
    }
    // First run of this save: bring in what the earlier rounds saved
    const get = (key: string): string | null => {
      try {
        return this.getItem(key);
      } catch {
        return null;
      }
    };
    this.doc = importLegacy(get, st);
    if (st.migratedFrom.length === 0 && !st.corrupt) return;
    if (this.write(this.doc)) {
      for (const key of st.migratedFrom) {
        try {
          this.storage()?.removeItem(key);
        } catch {
          // left in place: imported again only if the new save is ever lost
        }
      }
    }
  }

  /** Serialises and stores; false when storage refused. */
  private write(doc: SaveDoc): boolean {
    if (this.status.readOnly || this.suspended) return false;
    let ok = false;
    try {
      const s = this.storage();
      if (s) {
        s.setItem(this.key, JSON.stringify(doc));
        ok = true;
      }
    } catch {
      ok = false;
    }
    this.status.lastWriteOk = ok;
    if (ok) this.status.writes++;
    return ok;
  }

  /** Saves the active vehicle & world position so reloads resume where the player left off. */
  public setSession(vehicle: SavedVehicle, x: number, z: number, heading: number, parked: NonNullable<SavedSession['parked']>, flushNow = false): void {
    const pose = (p: SavedPose): SavedPose => ({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100, heading: Math.round(p.heading * 1000) / 1000 });
    this.doc.session = {
      vehicle,
      ...pose({ x, z, heading }),
      parked: Object.fromEntries(Object.entries(parked).map(([id, p]) => [id, pose(p)])),
      at: Date.now(),
    };
    if (flushNow) this.flush();
    else this.markDirty();
  }

  /**
   * Writes now: reads what is stored (another tab may have written), merges this tab's document
   * into it, adds this tab's counter increments, stores the result and adopts it.
   */
  public flush(): void {
    this.onBeforeFlush?.();
    this.flushTimersOff();
    let stored: SaveDoc | null = null;
    if (!this.status.readOnly && !this.suspended) {
      try {
        stored = this.parse(this.getItem(this.key));
      } catch {
        stored = null;
      }
      if (stored && stored.v > SAVE_VERSION) {
        // Another tab runs a newer version: leave its save alone from now on
        this.status.readOnly = true;
        this.status.newerVersion = stored.v;
        stored = null;
      }
    }
    const next = stored ? mergeDocs(stored, this.doc) : this.doc;
    if (this.pendingAny) {
      for (const k in this.pending) {
        next.stats[k] = (next.stats[k] ?? 0) + this.pending[k];
        this.pending[k] = 0;
      }
      this.pendingAny = false;
    }
    next.v = SAVE_VERSION;
    this.doc = next;
    this.write(next);
  }

  /** Another tab wrote: merge its document into this one (nothing is written back). */
  private mergeRaw(raw: string | null): void {
    const other = this.parse(raw);
    if (!other) return;
    if (other.v > SAVE_VERSION) {
      this.status.readOnly = true;
      this.status.newerVersion = other.v;
    }
    mergeDocs(this.doc, other);
    this.status.merges++;
    for (const fn of this.listeners) fn();
  }

  // ---- debug --------------------------------------------------------------------------------

  /** Debug: merge a document as if another tab had written it (the real `storage` path). */
  public debugMerge(raw: string): void {
    this.mergeRaw(raw);
  }

  /** Debug: hold every write until the page reloads (so seeded storage survives the reload). */
  public debugSuspend(): void {
    this.suspended = true;
  }

  /** Debug: this tab's counter increments not yet written. */
  public get pendingStats(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const k in this.pending) if (this.pending[k] > 0) out[k] = this.pending[k];
    return out;
  }

  /**
   * Stores this document as it is, without merging what is stored (a merge would bring back
   * what a debug reset just removed). Debug resets only.
   */
  public debugOverwrite(): void {
    this.flushTimersOff();
    for (const k in this.pending) {
      if (this.pending[k] > 0) this.doc.stats[k] = (this.doc.stats[k] ?? 0) + this.pending[k];
      this.pending[k] = 0;
    }
    this.pendingAny = false;
    this.write(this.doc);
  }

  private flushTimersOff(): void {
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    if (this.statsTimer !== null) window.clearTimeout(this.statsTimer);
    this.debounceTimer = this.statsTimer = null;
  }

  /** Debug: forget everything (the stored copy too, unless read only). */
  public debugReset(): void {
    this.doc = freshDoc();
    for (const k in this.pending) this.pending[k] = 0;
    this.pendingAny = false;
    this.debugOverwrite();
  }

  /** Debug: run the boot load again (after a test changed what is stored or how storage behaves). */
  public debugReload(): void {
    this.flushTimersOff();
    for (const k in this.pending) this.pending[k] = 0;
    this.pendingAny = false;
    this.doc = freshDoc();
    const st = this.status;
    st.available = st.readOnly = st.corrupt = false;
    st.newerVersion = null;
    st.migratedFrom.length = 0;
    st.legacyDroppedRuns.length = 0;
    this.load();
    for (const fn of this.listeners) fn();
  }
}

/** The game's save (one per page). */
export const progress = new ProgressStore();
progress.install();
