/**
 * What F does for the player on foot: one list, one entry per thing to get into or to start.
 * The nearest thing in reach is offered; a game played on a whole ground (`WHOLE_PLACE`) comes
 * after anything that can be touched. An entry that goes on for a while (a bench, a game) says
 * when it is on and how it ends, so whatever takes the player away ends it through endAll().
 * A new one is an entry in `footActions` (src/main.ts) and nothing else there.
 */
export const WHOLE_PLACE = 1000;

export interface FootAction {
  id: string;
  /** Distance to it when in reach, else null. */
  reach(): number | null;
  /** The prompt (`F: ...`). */
  label(): string;
  start(): void;
  /** On now: nothing else is offered meanwhile. */
  active?(): boolean;
  /** Ends it at once, wherever the player goes next. */
  end?(): void;
  /** While on, F stays an offer (its label) and calls start() again: getting up from a bench. */
  toggles?: boolean;
  /** Stays on under a jump's veil and ends when the player is put down. */
  endsOnArrival?: boolean;
}

export class FootActions {
  constructor(private readonly list: readonly FootAction[]) {}

  /** What F would do now, or null. */
  public find(): FootAction | null {
    const on = this.current();
    if (on) return on.toggles ? on : null;
    let best: FootAction | null = null;
    let bestD = Infinity;
    for (const a of this.list) {
      const d = a.reach();
      if (d !== null && d < bestD) {
        best = a;
        bestD = d;
      }
    }
    return best;
  }

  /** The one that is on. */
  public current(): FootAction | null {
    return this.list.find((a) => a.active?.()) ?? null;
  }

  /** The player is leaving: `covered` while a jump's veil still has to close over the view. */
  public endAll(covered = false): void {
    for (const a of this.list) if (a.active?.() && !(covered && a.endsOnArrival)) a.end?.();
  }
}
