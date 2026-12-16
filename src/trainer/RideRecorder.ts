import { PAUSE_S, encodeFit, type RideSample } from './fit';
import osm from '../world/osmZarzecze.json';

/**
 * Every ride on the trainer, recorded second by second from the first turn of the pedals and kept
 * in this browser (IndexedDB), so a reload, a crash or a lost trainer does not take it away.
 *
 * - A sample a second while the rider pedals or still rolls; standing still is a pause.
 * - Written every FLUSH_S seconds and when the page is hidden. What could not be written stays in
 *   memory, is tried again with the next write, and is part of the file either way.
 * - A ride ends when the rider unpairs the trainer. One cut off any other way goes on if the
 *   rider is back within RESUME_S.
 */

export interface RideInfo {
  /** Unix ms of the first sample. */
  id: number;
  /** Unix seconds of the last sample. */
  end: number;
  metres: number;
  /** Seconds ridden, stops left out, and the work done in them. */
  seconds: number;
  joules: number;
  chunks: number;
  done: boolean;
}

interface Chunk { ride: number; seq: number; samples: RideSample[] }

export interface RiderNow { x: number; y: number; z: number; watts: number; cadence: number | null; hr: number | null }

const FLUSH_S = 5;
const RESUME_S = 30 * 60;
/** Rolling slower than this without pedalling is standing (m/s). */
const STILL = 0.3;

// The map's projection (scripts/fetch-osm.mjs) and the lake's level, Y = 0
const M_PER_DEG_LAT = 111194.9;
const M_PER_DEG_LON = M_PER_DEG_LAT * Math.cos((osm.origin.lat * Math.PI) / 180);
const LAKE_ASL = 341.3;

const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB'));
});
const result = <T>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error ?? new Error('IndexedDB'));
});

export class RideRecorder {
  /** Newest first. */
  public rides: RideInfo[] = [];
  /** The list or a ride in it changed. */
  public onChange?: () => void;
  /** A ride could not be written: it lives in this page only. Once a ride. */
  public onUnsaved?: () => void;

  private db: IDBDatabase | null = null;
  private readonly opened: Promise<void>;
  private loaded = false;
  private current: RideInfo | null = null;
  private buffer: RideSample[] = [];
  private pending: Chunk[] = [];
  private writing: Promise<void> | null = null;
  private warned = false;
  private metres = 0;
  private lastT = 0;
  private lastClock = 0;
  private lastMetres = 0;
  private lastLive = false;

  /** `now`: the rider on the trainer, or null when nobody rides. */
  constructor(private readonly now: () => RiderNow | null) {
    this.opened = this.open();
    // Not from the frame loop: a hidden tab draws no frames, but the rider may well pedal on
    window.setInterval(() => this.tick(), 250);
    const save = (): void => void this.flush();
    document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
    window.addEventListener('pagehide', save);
  }

  /** Metres ridden in a frame (a jump on the map is not riding). */
  public roll(metres: number): void {
    this.metres += Math.abs(metres);
  }

  /** Seconds since the ride going on began, stops included; 0 before the first turn of the pedals. */
  public get elapsed(): number {
    return this.current ? Math.max(0, (Date.now() - this.current.id) / 1000) : 0;
  }

  /** The rider has unpaired the trainer: what comes next is another ride. */
  public finish(): void {
    if (!this.current) return;
    this.current.done = true;
    void this.flush(true);
    this.current = null;
  }

  /** The ride as a FIT file, up to now if it is still going on. */
  public async file(ride: RideInfo): Promise<File> {
    await this.flush();
    const chunks = new Map<number, RideSample[]>();
    if (this.db) {
      const range = IDBKeyRange.bound([ride.id, 0], [ride.id, Infinity]);
      const stored = await result(this.db.transaction('samples').objectStore('samples').getAll(range) as IDBRequest<Chunk[]>);
      for (const c of stored) chunks.set(c.seq, c.samples);
    }
    for (const c of this.pending) if (c.ride === ride.id) chunks.set(c.seq, c.samples);
    const samples = [...chunks].sort((a, b) => a[0] - b[0]).flatMap((c) => c[1]);
    const d = new Date(ride.id);
    const two = (n: number): string => String(n).padStart(2, '0');
    const name = `vice-village-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.fit`;
    return new File([encodeFit(samples, -d.getTimezoneOffset())], name, { type: 'application/octet-stream' });
  }

  private async open(): Promise<void> {
    try {
      const r = indexedDB.open('vv.rides', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('rides', { keyPath: 'id' });
        r.result.createObjectStore('samples', { keyPath: ['ride', 'seq'] });
      };
      this.db = await result(r);
      this.db.onversionchange = () => this.db?.close();
      const stored = await result(this.db.transaction('rides').objectStore('rides').getAll() as IDBRequest<RideInfo[]>);
      this.rides = stored.reverse();
    } catch (err) {
      console.warn('Rides are not stored:', err);
    }
    this.loaded = true;
    this.onChange?.();
  }

  private tick(): void {
    const t = Math.floor(Date.now() / 1000);
    if (!this.loaded || t <= this.lastT) return;
    const metres = this.metres - this.lastMetres;
    const clock = performance.now();
    const speed = this.lastT > 0 ? (metres * 1000) / (clock - this.lastClock) : 0;
    this.lastClock = clock;
    this.lastT = t;
    this.lastMetres = this.metres;
    const rider = this.now();
    const live = rider !== null && (rider.watts > 0 || (this.current !== null && speed > STILL));
    // The first still second closes the stretch at 0 km/h
    if (!rider || (!live && !this.lastLive)) {
      this.lastLive = false;
      if (this.buffer.length > 0) void this.flush();
      return;
    }
    this.lastLive = live;
    const ride = this.current ?? this.begin(t);
    const gap = t - ride.end;
    if (gap <= 0) return; // the clock was put back
    if (gap <= PAUSE_S) {
      ride.seconds += gap;
      ride.joules += rider.watts * gap;
    }
    ride.end = t;
    ride.metres += metres;
    this.buffer.push({
      t,
      lat: osm.origin.lat - rider.z / M_PER_DEG_LAT,
      lon: osm.origin.lon + rider.x / M_PER_DEG_LON,
      alt: Math.round((rider.y + LAKE_ASL) * 10) / 10,
      dist: Math.round(ride.metres * 100) / 100,
      speed: Math.round(speed * 1000) / 1000,
      watts: Math.round(rider.watts),
      cadence: rider.cadence === null ? null : Math.round(rider.cadence),
      hr: rider.hr,
    });
    if (this.buffer.length >= FLUSH_S) void this.flush();
  }

  private begin(t: number): RideInfo {
    const last = this.rides[0];
    if (last && !last.done && t > last.end && t - last.end < RESUME_S) return (this.current = last);
    this.warned = false;
    const ride: RideInfo = { id: t * 1000, end: t - 1, metres: 0, seconds: 0, joules: 0, chunks: 0, done: false };
    this.rides.unshift(ride);
    // Asks the browser not to clear the rides when the disk runs low
    void navigator.storage?.persist?.().catch(() => false);
    return (this.current = ride);
  }

  private async flush(always = false): Promise<void> {
    const ride = this.current;
    if (ride && this.buffer.length > 0) {
      this.pending.push({ ride: ride.id, seq: ride.chunks++, samples: this.buffer });
      this.buffer = [];
    } else if (!always && this.pending.length === 0) {
      return this.writing ?? undefined;
    }
    this.onChange?.();
    // One after another, so an older summary never lands on a newer one
    const before = this.writing;
    const mine = (async () => {
      await this.opened;
      await before;
      await this.write(ride);
    })();
    this.writing = mine;
    await mine;
    if (this.writing === mine) this.writing = null;
  }

  private async write(ride: RideInfo | null): Promise<void> {
    const chunks = this.pending.slice();
    try {
      if (!this.db) throw new Error('no database');
      const tx = this.db.transaction(['rides', 'samples'], 'readwrite');
      const finished = done(tx);
      for (const c of chunks) tx.objectStore('samples').put(c);
      const touched = new Set(chunks.map((c) => c.ride));
      if (ride) touched.add(ride.id);
      for (const r of this.rides) if (touched.has(r.id)) tx.objectStore('rides').put(r);
      await finished;
      this.pending = this.pending.filter((c) => !chunks.includes(c));
    } catch (err) {
      if (this.warned) return;
      this.warned = true;
      console.warn('Ride not stored:', err);
      this.onUnsaved?.();
    }
  }
}
