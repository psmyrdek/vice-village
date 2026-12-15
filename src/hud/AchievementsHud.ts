/**
 * Osiągnięcia on screen: the card for a newly earned one (the discovery card's style, in the
 * same place) and, on the full map, a counter that opens the list of all of them (earned ones
 * lit, the rest with their progress). Cards wait in a queue while a run is being timed and while
 * another card is on show. Nothing here runs per frame unless a card is waiting.
 */
import { ACHIEVEMENTS, formatAchievementProgress, type AchievementDef, type AchievementTracker } from '../world/Achievements';
import { CAR_PAINTS } from '../world/Runs';
import { moverCss, moverIconSvg } from './moverIcons';

const CARD_MS = 4200;

/** The pictogram: the mover's icon with the emoji as a badge, or the emoji alone. */
export function achievementIconHtml(def: AchievementDef): string {
  if (!def.mover) return `<span class="ach-emoji">${def.icon}</span>`;
  const badge = def.icon ? `<span class="ach-badge">${def.icon}</span>` : '';
  return `<span class="ach-mover" style="color:${moverCss(def.mover)}">${moverIconSvg(def.mover)}</span>${badge}`;
}

/** The paint an achievement opens, if any. */
export function achievementPaint(id: string): (typeof CAR_PAINTS)[number] | undefined {
  return CAR_PAINTS.find((p) => p.achievement === id);
}

export class AchievementsHud {
  private readonly card: HTMLElement;
  private readonly cardIcon: HTMLElement;
  private readonly cardName: HTMLElement;
  private readonly cardSub: HTMLElement;
  private readonly discoveryCard: HTMLElement | null;
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly list: HTMLElement;
  private readonly countEl: HTMLElement;
  /** Cards waiting, with the count of earned ones at the moment each was earned. */
  private readonly queue: Array<{ def: AchievementDef; earned: number }> = [];
  private cardUntil = 0;
  /** A card has come up (the chime goes with it, not with the moment it was earned). */
  public onShow?: (def: AchievementDef) => void;

  constructor(private readonly tracker: AchievementTracker) {
    const hud = document.getElementById('hud')!;
    this.card = document.createElement('div');
    this.card.id = 'hud-ach-card';
    this.card.className = 'discovery-card ach-card hidden';
    this.card.setAttribute('role', 'status');
    this.card.setAttribute('aria-live', 'polite');
    this.card.innerHTML = '<div class="ach-card-icon" aria-hidden="true"></div><div class="dcard-name"></div><div class="dcard-progress"></div>';
    hud.append(this.card);
    this.cardIcon = this.card.querySelector('.ach-card-icon') as HTMLElement;
    this.cardName = this.card.querySelector('.dcard-name') as HTMLElement;
    this.cardSub = this.card.querySelector('.dcard-progress') as HTMLElement;
    this.discoveryCard = document.getElementById('hud-discovery-card');

    // On the full map: the counter, and the list it opens
    const mapCard = document.querySelector('.map-card')!;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'map-ach';
    this.button.setAttribute('aria-label', 'Osiągnięcia');
    this.button.setAttribute('aria-expanded', 'false');
    this.panel = document.createElement('div');
    this.panel.className = 'ach-panel hidden';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'Osiągnięcia');
    this.panel.innerHTML = '<div class="ach-head"><span class="ach-count"></span><button class="map-btn ach-close" type="button" aria-label="Zamknij">✕</button></div><ul class="ach-list"></ul>';
    this.list = this.panel.querySelector('.ach-list') as HTMLElement;
    this.countEl = this.panel.querySelector('.ach-count') as HTMLElement;
    mapCard.querySelector('.map-tallies')!.append(this.button);
    mapCard.append(this.panel);
    this.button.addEventListener('click', () => {
      this.setOpen(this.panel.classList.contains('hidden'));
      this.button.blur();
    });
    this.panel.querySelector('.ach-close')!.addEventListener('click', () => this.setOpen(false));
    // The list closes with the map
    const modal = mapCard.closest('.map-modal');
    if (modal) {
      new MutationObserver(() => {
        if (modal.classList.contains('hidden')) this.setOpen(false);
      }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
    this.refresh();
  }

  public get isOpen(): boolean {
    return !this.panel.classList.contains('hidden');
  }

  public setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.panel.classList.toggle('hidden', !open);
    this.button.setAttribute('aria-expanded', String(open));
    if (open) this.renderList();
  }

  /** The counter (and the list when open) from the save. */
  public refresh(): void {
    const text = `🏆 ${this.tracker.earnedCount} / ${this.tracker.total}`;
    this.button.textContent = text;
    this.countEl.textContent = text;
    if (this.isOpen) this.renderList();
  }

  private renderList(): void {
    const rows: string[] = [];
    // Earned first (in list order), then the rest by how close they are
    const items = ACHIEVEMENTS.map((def, i) => {
      const earned = this.tracker.isEarned(def.id);
      const value = this.tracker.value(def);
      return { def, i, earned, value, share: earned ? 1 : Math.min(1, value / def.target) };
    });
    items.sort((a, b) => Number(b.earned) - Number(a.earned) || (a.earned ? a.i - b.i : b.share - a.share || a.i - b.i));
    for (const { def, earned, value, share } of items) {
      const paint = achievementPaint(def.id);
      const numbers = formatAchievementProgress(def, value, earned);
      const bar = !earned && def.unit !== 'once' ? `<span class="ach-bar"><i style="width:${(share * 100).toFixed(1)}%"></i></span>` : '';
      rows.push(
        `<li class="ach-row${earned ? ' earned' : ''}" data-id="${def.id}">` +
          `<span class="ach-icon">${achievementIconHtml(def)}</span>` +
          `<span class="ach-text"><b>${def.name}</b>${bar}${numbers ? `<small>${numbers}</small>` : ''}</span>` +
          (paint ? `<i class="ach-paint" style="--paint:${paint.css}"></i>` : '') +
        '</li>'
      );
    }
    this.list.innerHTML = rows.join('');
  }

  /** A newly earned achievement: its card is shown when nothing else is (see tick()). */
  public push(def: AchievementDef): void {
    this.queue.push({ def, earned: this.tracker.earnedCount });
    this.refresh();
  }

  /** Once a frame: shows the next waiting card when the way is clear. `hold`: a run is being timed. */
  public tick(hold: boolean): void {
    if (this.queue.length === 0) return;
    const now = performance.now();
    if (hold || now < this.cardUntil) return;
    if (this.discoveryCard && !this.discoveryCard.classList.contains('hidden')) return;
    const { def, earned } = this.queue.shift()!;
    this.cardIcon.innerHTML = achievementIconHtml(def);
    this.cardName.textContent = def.name;
    const paint = achievementPaint(def.id);
    this.cardSub.innerHTML = `${earned} / ${this.tracker.total}${paint ? `<i class="rp-paint" style="background:${paint.css}"></i>` : ''}`;
    this.card.classList.add('hidden');
    void this.card.offsetWidth;
    this.card.classList.remove('hidden');
    this.cardUntil = now + CARD_MS + 250;
    this.onShow?.(def);
    window.setTimeout(() => {
      if (performance.now() >= this.cardUntil - 300) this.card.classList.add('hidden');
    }, CARD_MS);
  }

  /** Debug: cards waiting, and whether one is on show. */
  public get debugState(): { queued: string[]; shown: string | null } {
    return { queued: this.queue.map((q) => q.def.id), shown: this.card.classList.contains('hidden') ? null : this.cardName.textContent };
  }
}
