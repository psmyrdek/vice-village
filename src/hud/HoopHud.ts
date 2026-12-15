import './hoop.css';
import { type HoopRound, type Outcome, SHOTS_PER_ROUND } from '../world/hoopShot';

const RESULT: Record<Outcome, string> = { swish: 'Czysto!', rim: 'Trafiony!', out: 'Obręcz', miss: 'Pudło' };

/**
 * The basketball round on screen: the two bars, the ten shots, the result. One button, the whole
 * layer: a click or a tap anywhere presses it (the phone layouts also show one under the thumb).
 * It is the first child of #hud, so every other control stays above it.
 */
export class HoopHud {
  private readonly root = document.createElement('div');
  private readonly aim: HTMLElement;
  private readonly power: HTMLElement;
  private readonly dots: HTMLElement[];
  private readonly count: HTMLElement;
  private readonly best: HTMLElement;
  private readonly flash: HTMLElement;
  private readonly end: HTMLElement;
  private shown = '';

  constructor(on: { press(): void; again(): void; leave(): void }) {
    const root = this.root;
    root.className = 'hoops';
    root.hidden = true;
    root.innerHTML = `
      <div class="hoop-score">
        <div class="hoop-dots">${'<i></i>'.repeat(SHOTS_PER_ROUND)}</div>
        <b class="hoop-count"></b><span class="hoop-best"></span>
      </div>
      <button class="hoop-x" type="button" aria-label="Zakończ">×</button>
      <div class="hoop-bar hoop-aim"><span>Kierunek</span><div class="hoop-track"><i></i></div></div>
      <div class="hoop-bar hoop-power"><span>Siła</span><div class="hoop-track"><i></i></div></div>
      <div class="hoop-flash" role="status" aria-live="polite"></div>
      <button class="hoop-press" type="button" tabindex="-1">Rzut</button>
      <div class="hoop-end" role="dialog" aria-label="Rzuty do kosza" hidden>
        <small>Rzuty do kosza</small><strong></strong><em></em>
        <div><button class="hoop-again" type="button">Jeszcze raz</button><button class="hoop-leave" type="button">Koniec</button></div>
      </div>`;
    const $ = (s: string): HTMLElement => root.querySelector<HTMLElement>(s)!;
    this.aim = $('.hoop-aim');
    this.power = $('.hoop-power');
    this.dots = [...root.querySelectorAll<HTMLElement>('.hoop-dots i')];
    this.count = $('.hoop-count');
    this.best = $('.hoop-best');
    this.flash = $('.hoop-flash');
    this.end = $('.hoop-end');
    root.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((e.target as HTMLElement).closest('.hoop-x, .hoop-end')) return;
      e.preventDefault(); // no focus on the button: Space would click it as well
      if (this.end.hidden) on.press();
    });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    const click = (s: string, f: () => void): void => $(s).addEventListener('click', (e) => {
      (e.currentTarget as HTMLElement).blur();
      f();
    });
    click('.hoop-x', on.leave);
    click('.hoop-again', on.again);
    click('.hoop-leave', on.leave);
    document.getElementById('hud')!.prepend(root);
  }

  show(on: boolean): void {
    this.root.hidden = !on;
    document.documentElement.classList.toggle('hoops-on', on);
  }

  newRound(best: number): void {
    this.end.hidden = true;
    this.flash.className = 'hoop-flash';
    this.flash.textContent = '';
    this.best.textContent = best > 0 ? `Rekord ${best}` : '';
    this.shown = '';
  }

  update(r: HoopRound): void {
    this.move(this.aim, r.marker('aim'), 'X');
    this.move(this.power, -r.marker('power'), 'Y');
    const key = `${r.phase}${r.shot}`;
    if (key === this.shown) return;
    this.shown = key;
    this.root.dataset.phase = r.phase;
    this.aim.classList.toggle('on', r.phase === 'aim');
    this.aim.classList.toggle('set', r.phase === 'power' || r.phase === 'throw' || r.phase === 'flight');
    this.power.classList.toggle('on', r.phase === 'power');
    this.power.classList.toggle('set', r.phase === 'throw' || r.phase === 'flight');
    this.count.textContent = `${r.made} / ${SHOTS_PER_ROUND}`;
    this.dots.forEach((d, i) => {
      d.className = i < r.results.length ? (r.results[i] ? 'in' : 'off') : i === r.shot ? 'now' : '';
    });
    if (r.phase === 'aim') this.flash.className = 'hoop-flash';
  }

  private move(bar: HTMLElement, at: number, axis: 'X' | 'Y'): void {
    (bar.lastElementChild!.firstElementChild as HTMLElement).style.transform = `translate${axis}(${(at * 50).toFixed(2)}%)`;
  }

  result(o: Outcome): void {
    this.flash.textContent = RESULT[o];
    this.flash.className = `hoop-flash show ${o === 'swish' || o === 'rim' ? 'in' : 'off'}`;
  }

  finish(made: number, best: number, record: boolean): void {
    this.flash.className = 'hoop-flash';
    this.best.textContent = `Rekord ${best}`;
    this.end.querySelector('strong')!.textContent = `${made} / ${SHOTS_PER_ROUND}`;
    const line = this.end.querySelector('em')!;
    line.textContent = record ? 'Nowy rekord!' : `Rekord ${best}`;
    line.classList.toggle('record', record);
    this.end.hidden = false;
  }
}
