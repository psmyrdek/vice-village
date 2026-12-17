/**
 * Odkrycia: real places around Jezioro Żywieckie the player can find. Getting within a place's
 * radius records it for good (the save, src/save/ProgressStore.ts, keyed by `id`: keep ids stable), whatever the
 * player is moving in. A place only counts when the player arrives at it: when a map jump or a
 * Backspace return drops the player inside a place, that place waits until they have left it
 * and come back (no message; the arrow then points elsewhere until they are out).
 */
import { FOOTBALL_PITCH, LANDMARKS, LANDMARK_POSITION_FIX, VENUES } from './mapData';
import { SUMMITS } from './corridors';
import { progress } from '../save/ProgressStore';

/** Who can reach a place: from the land, from the water, or both. Used for the next-target hint. */
export type DiscoveryAccess = 'land' | 'shore' | 'water';

export interface Discovery {
  id: string;
  name: string;
  /** Centre of the trigger circle, world metres. */
  x: number;
  z: number;
  /** Trigger radius (m), measured in the ground plane. */
  radius: number;
  /**
   * 'shore' places must be reachable on foot and by boat: their circle reaches both dry land and
   * water the boat can float in (BoatPhysics keeps the hull 11 m off the shore).
   */
  access: DiscoveryAccess;
  /** The map pin that already marks this place (LANDMARKS id): the marker sits on it. */
  landmark?: string;
}

const at = (id: string): readonly [number, number] => LANDMARK_POSITION_FIX[id];

export const DISCOVERIES: readonly Discovery[] = [
  { id: 'osp', name: 'Remiza OSP Zarzecze', x: -240, z: 236, radius: 45, access: 'land', landmark: 'way-198736242' },
  { id: 'kosciol', name: 'Kościół Wszystkich Świętych', x: 285, z: -30, radius: 40, access: 'land', landmark: 'way-91377550' },
  { id: 'kaplica', name: VENUES.cemetery.name, x: -480, z: -178, radius: 40, access: 'land', landmark: VENUES.cemetery.id },
  { id: 'szkola', name: 'Szkoła w Zarzeczu', x: -460, z: 125, radius: 45, access: 'land', landmark: 'way-198734990' },
  { id: 'szalas', name: VENUES.danceHall.name, x: 78, z: -12, radius: 40, access: 'land', landmark: VENUES.danceHall.id },
  // The pitch (100 x 64 m apron, centre spot included) and the clubhouse north-east of it
  { id: 'boisko', name: 'Boisko przy ul. Sportowej', x: FOOTBALL_PITCH.cx, z: FOOTBALL_PITCH.cz, radius: 60, access: 'land' },
  { id: 'stacja', name: 'Przystanek Pietrzykowice Żywieckie', x: -245, z: 1060, radius: 50, access: 'land', landmark: 'node-1762856495' },
  { id: 'halny', name: VENUES.marina.name, x: 440, z: -120, radius: 40, access: 'shore', landmark: VENUES.marina.id },
  { id: 'laguna', name: VENUES.lakeHotel.name, x: 377, z: -340, radius: 50, access: 'land', landmark: VENUES.lakeHotel.id },
  { id: 'jezioro', name: 'Środek Jeziora Żywieckiego', x: 1200, z: -300, radius: 120, access: 'water' },
  { id: 'zapora', name: 'Zapora w Tresnej', x: at('lm-zapora-tresna')[0], z: at('lm-zapora-tresna')[1], radius: 60, access: 'shore', landmark: 'lm-zapora-tresna' },
  { id: 'tresna', name: 'Tresna', x: 2685, z: -2645, radius: 50, access: 'land', landmark: 'lm-tresna' },
  // On the bay's shoreline: the beach side by land, the bay itself by boat
  { id: 'oczkow', name: 'Zatoka w Oczkowie', x: at('lm-oczkow')[0], z: at('lm-oczkow')[1], radius: 65, access: 'shore', landmark: 'lm-oczkow' },
  { id: 'zadziele', name: 'Plaża w Zadzielu', x: at('lm-zadziele')[0], z: at('lm-zadziele')[1], radius: 65, access: 'shore', landmark: 'lm-zadziele' },
  { id: 'most', name: 'Most na Sole w Żywcu', x: at('lm-zywiec-sola')[0], z: at('lm-zywiec-sola')[1], radius: 60, access: 'land', landmark: 'lm-zywiec-sola' },
  { id: 'przegibek', name: 'Przełęcz Przegibek', x: -3288, z: -8214, radius: 50, access: 'land', landmark: 'lm-przegibek' },
  // The ends of the other mountain roads
  ...SUMMITS.filter((s) => s.id !== 'przegibek').map(
    (s): Discovery => ({ id: s.id, name: s.name, x: s.x, z: s.z, radius: 50, access: 'land', landmark: LANDMARKS.find((l) => Math.hypot(l.x - s.x, l.z - s.z) < 60 && !l.minor)?.id })
  ),
];

// A landmark id that does not exist would silently drop the place's pin from the map
for (const d of DISCOVERIES) {
  if (d.landmark && !LANDMARKS.some((l) => l.id === d.landmark)) console.warn(`Odkrycia: no landmark ${d.landmark} for ${d.id}`);
}

/** Movers, as main.ts names them. */
export type DiscoveryMover = 'car' | 'roadbike' | 'mtb' | 'foot' | 'boat';

export interface DiscoveryEvent {
  place: Discovery;
  mover: DiscoveryMover;
  found: number;
  total: number;
  complete: boolean;
}

export interface DiscoveryTarget {
  place: Discovery;
  /** Distance to the edge of the trigger circle, metres (0 when inside). */
  distance: number;
  /** Bearing as a heading (0 = north / -Z, positive = towards west), radians. */
  bearing: number;
}

/** A place the player was dropped into counts again once they are this far outside its circle (m). */
const LEAVE_MARGIN_M = 5;

export class DiscoveryTracker {
  /** A relocation happened: on the next live frame, places containing the player wait. */
  private relocated = false;
  /** Places the player was dropped into: they count after the player has left them once. */
  private readonly waiting = new Set<string>();
  private revision = 0;
  /** Reused by nearest() (called every frame). */
  private readonly target: DiscoveryTarget = { place: DISCOVERIES[0], distance: 0, bearing: 0 };

  /** A new place was found. */
  public onDiscover?: (event: DiscoveryEvent) => void;

  /** Found places live in the save (ids this version does not know are kept there, not counted). */
  private get found(): Record<string, { mover: string; at: number }> {
    return progress.doc.discoveries;
  }

  public get total(): number {
    return DISCOVERIES.length;
  }

  public get foundCount(): number {
    let n = 0;
    for (const place of DISCOVERIES) if (this.found[place.id]) n++;
    return n;
  }

  /** Another tab found places: the HUD caches redraw. */
  public noteExternalChange(): void {
    this.revision++;
  }

  /** Bumps every time the set of found places changes (for HUD caches). */
  public get changeRevision(): number {
    return this.revision;
  }

  /** Ids of places the player was dropped into and has not left yet (they do not count yet). */
  public get waitingIds(): string[] {
    return [...this.waiting];
  }

  public isFound(id: string): boolean {
    return this.found[id] !== undefined;
  }

  public foundWith(id: string): DiscoveryMover | null {
    return (this.found[id]?.mover as DiscoveryMover | undefined) ?? null;
  }

  /** The player was moved without travelling (map jump, Backspace): arriving there does not count. */
  public noteJump(): void {
    this.relocated = true;
  }

  /** Debug relocation: puts the game in a known state, so a place the player stands in counts at once. */
  public noteRelocate(): void {
    this.relocated = false;
    this.waiting.clear();
  }

  /**
   * Called every frame with the active mover's position. `live` is false while nothing the
   * player does should count (opening cinematic, the map jump animation, before the start).
   */
  public update(x: number, z: number, mover: DiscoveryMover, live: boolean): void {
    if (!live) return;
    const relocated = this.relocated;
    this.relocated = false;
    if (relocated) this.waiting.clear();

    for (const place of DISCOVERIES) {
      if (this.found[place.id]) continue;
      const dx = x - place.x;
      const dz = z - place.z;
      const d2 = dx * dx + dz * dz;
      if (this.waiting.has(place.id)) {
        const out = place.radius + LEAVE_MARGIN_M;
        if (d2 > out * out) this.waiting.delete(place.id);
        continue;
      }
      if (d2 > place.radius * place.radius) continue;
      if (relocated) {
        this.waiting.add(place.id);
        continue;
      }
      this.found[place.id] = { mover, at: Date.now() };
      this.revision++;
      progress.markDirty();
      const found = this.foundCount;
      this.onDiscover?.({
        place,
        mover,
        found,
        total: DISCOVERIES.length,
        complete: found === DISCOVERIES.length,
      });
    }
  }

  /**
   * Nearest place still to find that this mover can reach: from the boat only places on or by
   * the water, on land everything but open water. A swimmer may head for either. Places the
   * player was just dropped into are skipped until they count. The returned object is reused.
   */
  public nearest(x: number, z: number, mover: DiscoveryMover, swimming: boolean): DiscoveryTarget | null {
    let best: Discovery | null = null;
    let bestD = Infinity;
    for (const place of DISCOVERIES) {
      if (this.found[place.id] || this.waiting.has(place.id)) continue;
      if (mover === 'boat' ? place.access === 'land' : !swimming && place.access === 'water') continue;
      const d = Math.hypot(x - place.x, z - place.z) - place.radius;
      if (d < bestD) {
        bestD = d;
        best = place;
      }
    }
    if (!best) return null;
    const t = this.target;
    t.place = best;
    t.distance = Math.max(0, bestD);
    t.bearing = Math.atan2(-(best.x - x), -(best.z - z));
    return t;
  }

  /** Debug: forget everything (and the saved copy). */
  public reset(): void {
    progress.doc.discoveries = {};
    this.waiting.clear();
    this.revision++;
    progress.debugOverwrite();
  }
}
