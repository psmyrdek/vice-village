import { PENALTY, type Slalom } from './Slalom';
import './winter.css';

const label = { ski: 'Narty', snowboard: 'Snowboard' };
const seconds = (value: number) => value.toFixed(2).replace('.', ',') + ' s';

export class WinterHud {
  private root = document.createElement('div');
  private find = (name: string) => this.root.querySelector<HTMLElement>('.wi-' + name)!;
  private left = new Set<number>();
  private right = new Set<number>();
  private readonly speed: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly gates: HTMLElement;
  private readonly cue: HTMLElement;
  private readonly feedback: HTMLElement;
  private readonly progress: HTMLElement;
  get steer() { return Number(!!this.right.size) - Number(!!this.left.size); }
  get braking() { return !!this.left.size && !!this.right.size; }

  constructor(key: (code: string) => void) {
    this.root.className = 'winter-ui';
    this.root.hidden = true;
    this.root.innerHTML = `
      <button class="wi-close" aria-label="Wróć na szczyt" data-key="Escape">×</button>
      <section class="wi-panel wi-choose" role="dialog" aria-label="Wybór sprzętu">
        <small>Skrzyczne · 1257 m</small>
        <strong>Zimowy slalom</strong>
        <p>Przejedź między chorągiewkami. Za każdą ominiętą bramkę doliczamy ${PENALTY} s.</p>
        <div class="wi-row">
          <button data-key="Digit1"><svg viewBox="0 0 68 48" aria-hidden="true"><path d="M11 45 30 7 Q34 0 38 6 L21 45 Z M30 45 49 7 Q53 0 57 6 L40 45 Z"/><path stroke="#14283b" stroke-width="4" d="M17 29h32"/></svg><kbd>1</kbd> Narty</button>
          <button data-key="Digit2"><svg viewBox="0 0 68 48" aria-hidden="true"><rect x="22" y="1" width="23" height="46" rx="11" transform="rotate(32 34 24)"/><path stroke="#14283b" stroke-width="5" d="m33 10 13 9 M22 29l13 9"/></svg><kbd>2</kbd> Snowboard</button>
        </div>
        <p class="wi-desktop">A / D &nbsp; skręt &nbsp; · &nbsp; S &nbsp; hamulec &nbsp; · &nbsp; R &nbsp; restart</p>
        <p class="wi-touch">Przytrzymaj strzałkę, żeby skręcić. Obie naraz hamują.</p>
      </section>
      <div class="wi-race">
        <div class="wi-bar"><span><small>Czas</small><b class="wi-clock"></b></span><span><small>Bramki</small><b class="wi-gates"></b></span><span><small>km/h</small><b class="wi-speed"></b></span><i class="wi-progress"></i></div>
        <div class="wi-cue"></div><div class="wi-feedback"></div>
        <div class="wi-desktop wi-keys">A / D &nbsp; skręt &nbsp; · &nbsp; S &nbsp; hamulec &nbsp; · &nbsp; R &nbsp; restart &nbsp; · &nbsp; Esc &nbsp; wyjście</div>
        <div class="wi-touch"><button class="wi-left" aria-label="W lewo">‹</button><button class="wi-right" aria-label="W prawo">›</button></div>
      </div>
      <section class="wi-panel wi-finish" role="dialog" aria-label="Wynik">
        <small class="wi-sport"></small><strong class="wi-result"></strong><p class="wi-details"></p>
        <div class="wi-row"><button data-key="KeyR">Powtórz</button><button data-key="Enter">Zmień sprzęt</button></div>
        <button data-key="Escape" class="wi-back">Wróć na szczyt</button>
      </section>`;
    this.speed = this.find('speed');
    this.clock = this.find('clock');
    this.gates = this.find('gates');
    this.cue = this.find('cue');
    this.feedback = this.find('feedback');
    this.progress = this.find('progress');
    for (const button of this.root.querySelectorAll('button[data-key]')) {
      button.addEventListener('click', () => {
        (button as HTMLElement).blur();
        key(button.getAttribute('data-key')!);
      });
    }
    const hold = (el: HTMLElement, ids: Set<number>) => {
      el.onpointerdown = e => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        ids.add(e.pointerId);
      };
      el.onlostpointercapture = e => ids.delete(e.pointerId);
    };
    hold(this.find('left'), this.left);
    hold(this.find('right'), this.right);
    this.root.oncontextmenu = e => e.preventDefault();
    window.addEventListener('blur', () => this.reset());
    document.body.appendChild(this.root);
  }

  private reset() {
    this.left.clear();
    this.right.clear();
  }

  show(active: boolean) {
    this.reset();
    this.root.hidden = !active;
    document.body.classList.toggle('winter-active', active);
  }

  draw(r: Slalom, crash: boolean, best: number) {
    const phase = crash ? 'finish' : r.phase;
    if (this.root.dataset.phase !== phase) {
      this.root.dataset.phase = phase;
      if (phase === 'finish') {
        this.reset();
        this.find('sport').textContent = 'Skrzyczne · ' + label[r.sport];
        this.find('result').textContent = crash ? 'Kolizja' : seconds(r.score);
        this.find('details').textContent = crash ? 'Przeszkoda na trasie. Spróbuj ją ominąć.' :
          `Bramki ${r.passed - r.missed}/${r.passed} · kara +${r.missed * PENALTY} s · rekord sesji ${seconds(best)}`;
      }
    }
    if (phase === 'choose' || phase === 'finish') return;
    this.speed.textContent = Math.round(r.speed * 3.6).toString();
    this.clock.textContent = seconds(r.time);
    this.gates.textContent = (r.passed - r.missed) + '/' + r.gates.length;
    this.progress.style.transform = 'scaleX(' + r.distance / r.length + ')';
    const gate = r.gates[r.passed];
    const cue = !gate ? 'META' : gate.offset < 0 ? '←' : gate.offset > 0 ? '→' : '↑';
    this.cue.textContent = phase === 'ready' ? Math.ceil(r.countdown).toString() : cue;
    this.feedback.textContent = r.feedback > 0 ? (r.hit ? 'Czysto!' : '+' + PENALTY + ' s') : '';
    this.feedback.classList.toggle('wi-miss', !r.hit);
  }
}
