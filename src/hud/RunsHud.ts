/**
 * Odcinki on the HUD: one panel that shows the run whose gate is near (destination, best time,
 * the three medal times), the clock while it runs (the next bend of the route with the distance
 * to it, the distance left along the route, the next medal time still in reach), and the result
 * when it ends. Car paints sit on the full map. DOM writes happen only when a shown value changes.
 */
import { CAR_PAINTS, MAX_MEDAL_POINTS, START_HOLD_S, formatRunTime, type Medal, type RunDef } from '../world/Runs';
import { moverCss, moverIconSvg, type MoverKind } from './moverIcons';
import { ACHIEVEMENTS } from '../world/Achievements';

export const MEDAL_CSS: Record<Medal, string> = { gold: '#f5b700', silver: '#cbd5e1', bronze: '#c8793a' };
const MEDALS: Medal[] = ['gold', 'silver', 'bronze'];

type PanelState = 'hidden' | 'near' | 'armed' | 'running' | 'done' | 'aborted';

/**
 * What the turn indicator shows: a bend (degrees, + = left), a roundabout (the exit's heading
 * change and how far round it goes, degrees anticlockwise), the finish, or the road straight on.
 */
export type TurnCue =
  | { kind: 'turn'; angle: number; dist: number }
  | { kind: 'roundabout'; angle: number; travel: number; dist: number }
  | { kind: 'finish'; dist: number }
  | { kind: 'straight'; dist: number };

/** Cache key of a cue's glyph (15 degree steps). */
const glyphKeyOf = (cue: TurnCue): string =>
  cue.kind === 'turn' ? `t${Math.round(cue.angle / 15) * 15}` : cue.kind === 'roundabout' ? `r${Math.round(cue.travel / 15) * 15}` : cue.kind;

const glyphCache = new Map<string, string>();

/**
 * The turn glyph: a stem that bends by the turn's angle into an arrowhead (a hairpin folds right
 * back), or a chequered flag for the finish. SVG markup, cached per 15 degrees.
 */
function turnGlyph(cue: TurnCue): string {
  const key = glyphKeyOf(cue);
  let svg = glyphCache.get(key);
  if (svg) return svg;
  if (cue.kind === 'roundabout') {
    // The ring seen from above with the direction of travel up: in from the bottom, round it
    // anticlockwise (right first, as traffic goes) and out of the exit with an arrowhead
    const R = 6.5;
    const cy = -1;
    const travel = (Math.round(cue.travel / 15) * 15 * Math.PI) / 180;
    const phi = -Math.PI / 2 + Math.max(0.2, Math.min(Math.PI * 2 - 0.2, travel));
    const ex = R * Math.cos(phi);
    const ey = cy - R * Math.sin(phi);
    const ox = Math.cos(phi);
    const oy = -Math.sin(phi);
    const x2 = ex + ox * 5;
    const y2 = ey + oy * 5;
    const hx = x2 + ox * 6.5;
    const hy = y2 + oy * 6.5;
    const head = `M${(x2 - oy * 5.5).toFixed(1)} ${(y2 + ox * 5.5).toFixed(1)}L${hx.toFixed(1)} ${hy.toFixed(1)}L${(x2 + oy * 5.5).toFixed(1)} ${(y2 - ox * 5.5).toFixed(1)}Z`;
    const large = travel > Math.PI ? 1 : 0;
    const d = `M0 16V${(cy + R).toFixed(1)}A${R} ${R} 0 ${large} 0 ${ex.toFixed(1)} ${ey.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`;
    svg = `<svg viewBox="-20 -20 40 40" aria-hidden="true"><circle class="tg-ring" cx="0" cy="${cy}" r="${R}"/><path class="tg-line" d="${d}"/><path class="tg-head" d="${head}"/></svg>`;
  } else if (cue.kind === 'finish') {
    let cells = '';
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) if ((r + c) % 2 === 0) cells += `<rect x="${-6 + c * 4}" y="${-13 + r * 4}" width="4" height="4"/>`;
    svg = `<svg viewBox="-20 -20 40 40" aria-hidden="true"><path class="tg-line" d="M-6 15V-13"/><rect class="tg-flag" x="-6" y="-13" width="16" height="12"/><g class="tg-chk">${cells}</g></svg>`;
  } else {
    const theta = cue.kind === 'turn' ? (Math.round(cue.angle / 15) * 15 * Math.PI) / 180 : 0;
    const abs = Math.abs(theta);
    const r = abs > 2.2 ? 5 : 7.5;
    let x = abs > 2.2 ? (theta > 0 ? 5 : -5) : 0;
    let y = 14;
    let d = `M${x} ${y}`;
    let dx = 0;
    let dy = -1;
    // Straight stem, the bend, a short exit
    const stem = abs > 2.2 ? 12 : abs > 0.01 ? 9 : 22;
    x += dx * stem;
    y += dy * stem;
    d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
    const steps = Math.max(1, Math.round(abs / 0.2));
    const phi = -theta / steps; // a left turn turns anticlockwise on screen
    for (let i = 0; i < steps; i++) {
      const ndx = dx * Math.cos(phi) - dy * Math.sin(phi);
      const ndy = dx * Math.sin(phi) + dy * Math.cos(phi);
      const l = (r * abs) / steps;
      x += ((dx + ndx) / 2) * l;
      y += ((dy + ndy) / 2) * l;
      dx = ndx;
      dy = ndy;
      d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    const exit = abs > 2.2 ? 6 : abs > 0.01 ? 4 : 0;
    x += dx * exit;
    y += dy * exit;
    d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
    // Arrowhead along the final direction
    const hx = x + dx * 7;
    const hy = y + dy * 7;
    const px = -dy;
    const py = dx;
    const head = `M${(x + px * 6).toFixed(1)} ${(y + py * 6).toFixed(1)}L${hx.toFixed(1)} ${hy.toFixed(1)}L${(x - px * 6).toFixed(1)} ${(y - py * 6).toFixed(1)}Z`;
    svg = `<svg viewBox="-20 -20 40 40" aria-hidden="true"><path class="tg-line" d="${d}"/><path class="tg-head" d="${head}"/></svg>`;
  }
  glyphCache.set(key, svg);
  return svg;
}

/** The step a distance is shown in: 10 m below a kilometre, 100 m above. */
const distStep = (m: number): number => (m <= 0 ? -2 : m >= 1000 ? 100000 + Math.round(m / 100) : Math.max(1, Math.round(m / 10)));
const fmtDist = (m: number): string => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);

const GO = 'START';

export class RunsHud {
  private readonly el: HTMLElement;
  private readonly iconEl: HTMLElement;
  private readonly turnEl: HTMLElement;
  private readonly turnGlyphEl: HTMLElement;
  private readonly turnDistEl: HTMLElement;
  private readonly destEl: HTMLElement;
  private readonly distEl: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly tagEl: HTMLElement;
  private readonly ladderEls: HTMLElement[];
  private readonly paintsEl: HTMLElement;
  private readonly paintPointsEl: HTMLElement;
  private readonly swatchEls: HTMLButtonElement[] = [];

  private state: PanelState = 'hidden';
  private runId = '';
  private mover: MoverKind | '' = '';
  private lastTime = '';
  private lastDist = '';
  private lastGlyph = '';
  private lastGlyphKey = '';
  private lastTurnDist = NaN;
  private lastDistKey = NaN;
  private lastSoon = false;
  private lastOff = false;
  private holdUntil = 0;
  private lastFill = -1;
  /** The start countdown across the middle of the screen: 5 to 1, then START. */
  private readonly countEl: HTMLElement;
  private lastCount = '';
  /** The finish name needs fitting (new name, resize, or the panel had no layout yet). */
  private destPending = false;

  /** A paint swatch was picked on the map. */
  public onPaint?: (index: number) => void;

  constructor() {
    const hud = document.getElementById('hud')!;
    this.el = document.createElement('div');
    this.el.id = 'hud-run';
    this.el.className = 'run-panel hidden';
    this.el.setAttribute('role', 'status');
    this.el.innerHTML = `
      <span class="rp-icon"></span>
      <span class="rp-turn" hidden><span class="rp-glyph"></span><b class="rp-tdist"></b></span>
      <span class="rp-main">
        <span class="rp-head"><span class="rp-dest"></span><span class="rp-dist"></span></span>
        <span class="rp-body"><span class="rp-time"></span><span class="rp-tag"></span><span class="rp-ladder">${MEDALS.map((m) => `<span class="rp-medal" data-medal="${m}"><i></i><b></b></span>`).join('')}</span></span>
      </span>`;
    this.countEl = document.createElement('div');
    this.countEl.id = 'run-count';
    this.countEl.setAttribute('aria-live', 'assertive');
    hud.append(this.el, this.countEl);
    const q = (sel: string) => this.el.querySelector(sel) as HTMLElement;
    this.iconEl = q('.rp-icon');
    this.turnEl = q('.rp-turn');
    this.turnGlyphEl = q('.rp-glyph');
    this.turnDistEl = q('.rp-tdist');
    this.destEl = q('.rp-dest');
    this.distEl = q('.rp-dist');
    this.timeEl = q('.rp-time');
    this.tagEl = q('.rp-tag');
    this.ladderEls = Array.from(this.el.querySelectorAll<HTMLElement>('.rp-medal'));
    window.addEventListener('resize', () => {
      this.destPending = this.runId !== '';
    });

    // Car paints on the full map: medal points, then a swatch per paint (locked ones show the points they need)
    const card = document.querySelector('.map-card')!;
    this.paintsEl = document.createElement('div');
    this.paintsEl.className = 'map-paints';
    this.paintsEl.setAttribute('role', 'group');
    this.paintsEl.setAttribute('aria-label', 'Lakier');
    this.paintPointsEl = document.createElement('span');
    this.paintPointsEl.className = 'mp-points';
    this.paintsEl.append(this.paintPointsEl);
    CAR_PAINTS.forEach((p, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mp-swatch';
      b.style.setProperty('--paint', p.css);
      b.dataset.points = String(p.points);
      b.addEventListener('click', () => {
        if (!b.classList.contains('locked')) this.onPaint?.(i);
        b.blur();
      });
      this.swatchEls.push(b);
      this.paintsEl.append(b);
    });
    card.append(this.paintsEl);
  }

  /**
   * Medal points and paints: which are open and which is on the car. A locked paint shows the
   * points it needs, or the icon of the achievement that opens it.
   */
  public setPaints(points: number, current: number, isOpen: (index: number) => boolean): void {
    this.paintPointsEl.innerHTML = `<i></i>${points}<span>/${MAX_MEDAL_POINTS}</span>`;
    this.swatchEls.forEach((b, i) => {
      const paint = CAR_PAINTS[i];
      const locked = !isOpen(i);
      b.classList.toggle('locked', locked);
      b.classList.toggle('current', i === current);
      b.classList.toggle('by-achievement', !!paint.achievement);
      b.textContent = !locked ? '' : paint.achievement ? ACHIEVEMENTS.find((a) => a.id === paint.achievement)?.icon ?? '' : String(paint.points);
      b.setAttribute('aria-pressed', String(i === current));
    });
  }

  private setRun(run: RunDef): void {
    if (run.id === this.runId) return;
    this.runId = run.id;
    if (this.mover !== run.mover) {
      this.mover = run.mover;
      this.iconEl.innerHTML = moverIconSvg(run.mover);
      this.el.style.setProperty('--mover', moverCss(run.mover));
    }
    this.destEl.textContent = run.finishName;
    this.destPending = true;
    this.ladderEls.forEach((el, i) => {
      el.querySelector('b')!.textContent = formatRunTime(run.medals[i]);
    });
  }

  /**
   * Fits the finish name into the panel: on one line when it fits, else on two (CSS line clamp,
   * balanced), else a slightly smaller letter (not below 80 %). The ellipsis is the last resort.
   */
  private fitDest(): void {
    if (!this.destPending) return;
    const el = this.destEl;
    el.style.fontSize = '';
    if (el.clientWidth === 0) return; // no layout yet (panel hidden): next frame
    this.destPending = false;
    for (let scale = 0.95; el.scrollHeight > el.clientHeight + 1 && scale >= 0.8; scale -= 0.05) {
      el.style.fontSize = `${scale.toFixed(2)}em`;
    }
  }

  private setState(state: PanelState): void {
    if (state === this.state) return;
    this.state = state;
    // The turn indicator comes and goes with the state: the name has another width to fit
    this.destPending = true;
    this.el.classList.toggle('hidden', state === 'hidden');
    if (state !== 'done') this.el.classList.remove('record', 'flash');
    if (state !== 'armed') this.el.classList.remove('holding');
    if (state !== 'running') {
      this.lastDistKey = NaN;
      this.lastTurnDist = NaN;
      this.turnEl.hidden = true;
      this.el.classList.remove('soon', 'off');
      this.lastSoon = this.lastOff = false;
    }
    this.el.dataset.state = state;
  }

  /** What stands in the middle of the screen; '' clears it. A new element each time plays the pop again. */
  private setCount(text: string): void {
    if (text === this.lastCount) return;
    this.lastCount = text;
    if (!text) {
      this.countEl.replaceChildren();
      return;
    }
    const b = document.createElement('b');
    b.textContent = text;
    b.classList.toggle('go', text === GO);
    this.countEl.replaceChildren(b);
  }

  private setTime(text: string): void {
    if (text === this.lastTime) return;
    this.lastTime = text;
    this.timeEl.textContent = text;
  }

  private setTag(text: string, medal: Medal | null): void {
    if (this.tagEl.textContent === text && !this.tagEl.firstElementChild) return;
    this.tagEl.textContent = text;
    this.tagEl.style.color = medal ? MEDAL_CSS[medal] : '';
  }

  /** Earned medals lit on the ladder; with `reachFrom` (seconds) the times already past are dimmed. */
  private setLadder(earned: Medal | null, reachFrom: number | null, run: RunDef): void {
    const rank = earned ? MEDALS.indexOf(earned) : 3;
    this.ladderEls.forEach((el, i) => {
      el.classList.toggle('earned', i >= rank);
      el.classList.toggle('gone', reachFrom !== null && run.medals[i] < reachFrom);
    });
  }

  /** True while a result or an abort is still on show (the panel then ignores "near"). */
  private holding(now: number): boolean {
    return (this.state === 'done' || this.state === 'aborted') && now < this.holdUntil;
  }

  /** The gate near the player (not timing): destination, best time, medal times. */
  public showNear(run: RunDef, best: number | null, medal: Medal | null, armed: boolean, hold: number): void {
    const now = performance.now();
    // Before the check below: the count also runs while the last result is still on show
    const counting = armed && hold > 0;
    this.countEl.style.setProperty('--mover', moverCss(run.mover));
    this.setCount(counting ? String(Math.max(1, Math.ceil(START_HOLD_S - hold))) : '');
    if (this.holding(now) && run.id === this.runId) return;
    this.setRun(run);
    this.setState(armed ? 'armed' : 'near');
    this.fitDest();
    this.distEl.textContent = '';
    this.lastDist = '';
    // Armed: a ring round the icon fills with the countdown
    this.setTime(best !== null ? formatRunTime(best) : '–:––');
    const fill = armed ? Math.round((hold / START_HOLD_S) * 40) / 40 : 0;
    if (fill !== this.lastFill) {
      this.lastFill = fill;
      this.el.style.setProperty('--hold', `${fill * 360}deg`);
    }
    this.el.classList.toggle('holding', counting);
    this.setTag('', null);
    this.timeEl.style.color = !armed && medal ? MEDAL_CSS[medal] : '';
    this.setLadder(medal, null, run);
  }

  /** Nothing to show (no gate near, nothing running). A result stays up until its time is out. */
  public hide(): void {
    this.setCount('');
    if (this.holding(performance.now())) return;
    this.setState('hidden');
    this.runId = '';
  }

  /**
   * The clock, the next bend (or the finish) with the distance to it, and the distance left
   * along the route. `off`: the mover is off the route (the indicator turns warning red).
   */
  public showRunning(run: RunDef, seconds: number, remaining: number, cue: TurnCue, off: boolean, split: string): void {
    // Only straight out of the count: it fades by itself (style.css) and stays until the state changes
    if (this.lastCount) this.setCount(GO);
    this.setRun(run);
    this.setState('running');
    this.fitDest();
    this.turnEl.hidden = false;
    this.timeEl.style.color = '';
    this.setTime(formatRunTime(seconds));
    // Strings are only built when the shown value changes (10 m steps, 0.1 km past a kilometre)
    const distKey = distStep(remaining);
    if (distKey !== this.lastDistKey) {
      this.lastDistKey = distKey;
      this.lastDist = remaining <= 0 ? '' : fmtDist(remaining);
      this.distEl.textContent = this.lastDist;
    }
    const glyphKey = glyphKeyOf(cue);
    if (glyphKey !== this.lastGlyphKey) {
      this.lastGlyphKey = glyphKey;
      this.lastGlyph = turnGlyph(cue);
      this.turnGlyphEl.innerHTML = this.lastGlyph;
    }
    const tdKey = cue.kind === 'straight' ? -1 : distStep(Math.max(0, cue.dist));
    if (tdKey !== this.lastTurnDist) {
      this.lastTurnDist = tdKey;
      this.turnDistEl.textContent = tdKey < 0 ? '' : fmtDist(Math.max(0, cue.dist));
    }
    const soon = cue.kind !== 'straight' && cue.dist < 60;
    if (soon !== this.lastSoon) {
      this.lastSoon = soon;
      this.el.classList.toggle('soon', soon);
    }
    if (off !== this.lastOff) {
      this.lastOff = off;
      this.el.classList.toggle('off', off);
    }
    if (this.tagEl.textContent !== split) {
      this.setTag(split, null);
      this.tagEl.style.color = split.startsWith('−') ? '#b7ff80' : split.startsWith('+') ? '#ff9787' : '';
    }
    this.setLadder(null, seconds, run);
  }

  /** The result: time, medal, record or the gap to the best time. */
  public showResult(run: RunDef, seconds: number, previousBest: number | null, record: boolean, medal: Medal | null, newPaintCss: string | null): void {
    this.setRun(run);
    this.setState('done');
    this.fitDest();
    this.distEl.textContent = '';
    this.lastDist = '';
    this.setTime(formatRunTime(seconds));
    this.timeEl.style.color = medal ? MEDAL_CSS[medal] : '';
    if (record && previousBest !== null) this.setTag(`−${(previousBest - seconds).toFixed(1)}`, 'gold');
    else if (record) this.setTag('', null);
    else this.setTag(`+${(seconds - (previousBest ?? seconds)).toFixed(1)}`, null);
    this.el.classList.toggle('record', record);
    if (newPaintCss) {
      // A paint opened by this result: its swatch joins the time (it is already on the car)
      const sw = document.createElement('i');
      sw.className = 'rp-paint';
      sw.style.background = newPaintCss;
      this.tagEl.append(sw);
    }
    this.setLadder(medal, null, run);
    this.holdUntil = performance.now() + 7000;
    // Restart the flash when one result follows another
    this.el.classList.remove('flash');
    void this.el.offsetWidth;
    this.el.classList.add('flash');
  }

  /** The run ended without a time. */
  public showAborted(run: RunDef): void {
    this.setRun(run);
    this.setState('aborted');
    this.el.classList.remove('record');
    this.holdUntil = performance.now() + 1800;
  }

  /** Drops any result on show (map jump, Backspace). */
  public clearHold(): void {
    this.holdUntil = 0;
  }

  public get panelState(): string {
    return this.state;
  }
}
