import './match.css';
import type { Fixture } from '../match/fixture';

/**
 * The arcade match's own HUD: the score board, the panel at half-time and full time, and on touch
 * screens a thumb stick and at most two buttons. `html.match-on` hides everything that belongs to
 * driving and exploring.
 */
export class MatchHud {
  public onPass?: () => void;
  public onShoot?: () => void;
  public onSwitch?: () => void;
  public onLeave?: () => void;
  public onAgain?: () => void;
  /** Thumb stick, screen space: x right, y up, length 0..1. */
  public readonly stick = { x: 0, y: 0 };

  private readonly el = document.createElement('div');
  private readonly q = <T extends HTMLElement>(s: string): T => this.el.querySelector<T>(s)!;
  private readonly pad: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly pass: HTMLButtonElement;
  private readonly shoot: HTMLButtonElement;
  private readonly swap: HTMLButtonElement;
  private readonly arrow: HTMLElement;
  private thumb: number | null = null;
  private cx = 0;
  private cy = 0;
  private readonly keycaps: { el: HTMLElement; codes: string[] }[];
  private shown = '';
  private ball: boolean | null = null;

  constructor() {
    this.el.className = 'match-hud';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="mh-board" role="status">
        <div class="mh-team"><i></i><span></span><b>0</b></div>
        <div class="mh-team"><i></i><span></span><b>0</b></div>
        <div class="mh-clock"><span class="mh-half">1. połowa</span><span class="mh-time">3:00</span></div>
      </div>
      <button class="mh-leave" type="button" aria-label="Wyjdź z meczu"><kbd>Esc</kbd><span>Wyjdź</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12 M18 6L6 18"/></svg></button>
      <div class="mh-touch">
        <div class="mh-zone" aria-label="Ruch"><div class="mh-pad"><div class="mh-knob"></div></div></div>
        <button class="mh-btn mh-shoot" type="button">Strzał</button>
        <button class="mh-btn mh-swap" type="button">Zmień</button>
        <button class="mh-btn mh-pass" type="button">Odbiór</button>
      </div>
      <div class="mh-goal" hidden><span></span></div>
      <div class="mh-man" hidden></div>
      <div class="mh-keys mh-left" aria-hidden="true">
        <div class="mh-wasd"><kbd data-k="KeyW ArrowUp">W</kbd><kbd data-k="KeyA ArrowLeft">A</kbd><kbd data-k="KeyS ArrowDown">S</kbd><kbd data-k="KeyD ArrowRight">D</kbd></div>
        <div class="mh-key"><kbd data-k="ShiftLeft ShiftRight">Shift</kbd><span>Sprint</span></div>
      </div>
      <div class="mh-keys mh-right" aria-hidden="true">
        <div class="mh-key mh-k-pass"><kbd data-k="KeyJ KeyE">J</kbd><span>Podanie</span></div>
        <div class="mh-key mh-k-shoot"><kbd data-k="KeyK Space">K</kbd><span>Strzał</span></div>
        <div class="mh-key mh-k-swap"><kbd data-k="KeyL KeyQ">L</kbd><span>Zmień</span></div>
      </div>
      <div class="mh-panel" hidden>
        <h2></h2>
        <div class="mh-result"><span></span><b></b><span></span></div>
        <div class="mh-actions"><button class="mh-again" type="button">Jeszcze raz</button><button class="mh-exit" type="button">Wyjdź</button></div>
      </div>`;
    document.getElementById('hud')!.append(this.el);
    this.pad = this.q('.mh-pad');
    this.knob = this.q('.mh-knob');
    this.pass = this.q('.mh-pass');
    this.shoot = this.q('.mh-shoot');
    this.swap = this.q('.mh-swap');
    this.arrow = this.q('.mh-man');
    this.keycaps = [...this.el.querySelectorAll<HTMLElement>('[data-k]')].map((el) => ({ el, codes: el.dataset.k!.split(' ') }));
    const tap = (b: HTMLElement, run: () => void): void => {
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        run();
      });
    };
    tap(this.pass, () => this.onPass?.());
    tap(this.shoot, () => this.onShoot?.());
    tap(this.swap, () => this.onSwitch?.());
    const click = (s: string, run: () => void): void => {
      const b = this.q(s);
      b.addEventListener('click', () => {
        b.blur(); // Space belongs to the shot
        run();
      });
    };
    click('.mh-leave', () => this.onLeave?.());
    click('.mh-exit', () => this.onLeave?.());
    click('.mh-again', () => this.onAgain?.());

    // The stick is wherever the left thumb lands
    const zone = this.q('.mh-zone');
    zone.addEventListener('pointerdown', (e) => {
      if (this.thumb !== null) return;
      e.preventDefault();
      zone.setPointerCapture(e.pointerId);
      this.thumb = e.pointerId;
      const box = zone.getBoundingClientRect();
      this.cx = e.clientX;
      this.cy = e.clientY;
      this.pad.style.left = `${this.cx - box.left}px`;
      this.pad.style.top = `${this.cy - box.top}px`;
      this.pad.classList.add('held');
      this.move(e);
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.thumb) this.move(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      zone.addEventListener(type, (e) => {
        if (e.pointerId === this.thumb) this.release();
      });
    }
    window.addEventListener('blur', () => this.release());
    window.addEventListener('resize', () => this.release());
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private move(e: PointerEvent): void {
    const R = 46;
    const dx = e.clientX - this.cx;
    const dy = e.clientY - this.cy;
    const d = Math.hypot(dx, dy);
    const k = d > R ? R / d : 1;
    this.knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    this.stick.x = d < 7 ? 0 : (dx * k) / R;
    this.stick.y = d < 7 ? 0 : (-dy * k) / R;
  }

  public release(): void {
    this.thumb = null;
    this.stick.x = this.stick.y = 0;
    this.knob.style.transform = '';
    this.pad.style.left = this.pad.style.top = '';
    this.pad.classList.remove('held');
  }

  /** An arrow at the edge towards the player's man while he is out of the view (-1..1 is the view). */
  public pointTo(x: number, y: number): void {
    const out = Math.abs(x) > 1 || Math.abs(y) > 1;
    this.arrow.hidden = !out;
    if (!out) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Above the thumbs on a touch screen
    const low = document.documentElement.classList.contains('touch-ui') && h > w ? 250 : 30;
    const tx = ((x + 1) / 2) * w;
    const ty = ((1 - y) / 2) * h;
    const px = Math.min(w - 30, Math.max(30, tx));
    const py = Math.min(h - low, Math.max(90, ty));
    this.arrow.style.transform = `translate(${px}px, ${py}px) rotate(${Math.atan2(ty - py, tx - px)}rad)`;
  }

  public show(f: Fixture): void {
    this.el.hidden = false;
    document.documentElement.classList.add('match-on');
    const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
    this.el.querySelectorAll<HTMLElement>('.mh-team').forEach((row, t) => {
      row.querySelector('span')!.textContent = f.names[t];
      row.querySelector<HTMLElement>('i')!.style.background = `linear-gradient(${hex(f.kits[t].shirt)} 62%, ${hex(f.kits[t].shorts)} 62%)`;
    });
    const ends = this.el.querySelectorAll('.mh-result span');
    f.names.forEach((n, t) => (ends[t].textContent = n));
    this.shown = '';
    this.ball = null;
    this.update(f);
  }

  /** The keys on screen light up while they are held. */
  public light(held: ReadonlySet<string>): void {
    for (const { el, codes } of this.keycaps) el.classList.toggle('down', codes.some((c) => held.has(c)));
  }

  public hide(): void {
    this.release();
    this.el.hidden = true;
    document.documentElement.classList.remove('match-on');
  }

  public update(f: Fixture): void {
    const s = f.sim;
    const left = Math.max(0, Math.ceil(180 - s.clock));
    const key = `${s.score}|${left}|${s.half}|${s.phase}|${s.celebrating !== null}`;
    if (key !== this.shown) {
      this.shown = key;
      this.el.querySelectorAll('.mh-team b').forEach((b, t) => (b.textContent = String(s.score[t])));
      this.q('.mh-half').textContent = `${s.half}. połowa`;
      this.q('.mh-time').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      const stop = s.phase === 'break' || s.phase === 'full';
      this.q('.mh-panel').hidden = !stop;
      this.q('.mh-actions').hidden = s.phase !== 'full';
      this.q('.mh-panel h2').textContent = s.phase === 'full' ? 'Koniec meczu' : 'Przerwa';
      this.q('.mh-result b').textContent = `${s.score[0]} : ${s.score[1]}`;
      this.q('.mh-touch').hidden = s.phase === 'full';
      this.el.querySelectorAll<HTMLElement>('.mh-keys').forEach((k) => (k.hidden = s.phase === 'full'));
      const goal = this.q('.mh-goal');
      goal.hidden = s.celebrating === null;
      if (s.celebrating) goal.querySelector('span')!.textContent = 'Gol!';
    }
    if (s.hasBall !== this.ball) {
      this.ball = s.hasBall;
      this.pass.textContent = s.hasBall ? 'Podanie' : 'Odbiór';
      this.shoot.hidden = !s.hasBall;
      this.swap.hidden = s.hasBall;
      this.q('.mh-k-pass span').textContent = this.pass.textContent;
      this.q('.mh-k-shoot').classList.toggle('off', !s.hasBall);
      this.q('.mh-k-swap').classList.toggle('off', s.hasBall);
    }
  }
}
