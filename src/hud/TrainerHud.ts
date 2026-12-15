import type { RideChoice } from '../vehicle/RideGuide';
import { BluetoothTrainer } from '../trainer/BluetoothTrainer';
import { moverIconSvg } from './moverIcons';
import './trainer.css';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
};

/** An arrow bending `angle` radians off straight ahead (+ = left). */
function arrowSvg(angle: number): string {
  const x = -Math.sin(angle) * 8.5;
  const y = -Math.cos(angle) * 8.5;
  const tip = [12 + x, 13 + y];
  const wing = (a: number): string => `${(tip[0] + Math.sin(angle + a) * 5).toFixed(1)} ${(tip[1] + Math.cos(angle + a) * 5).toFixed(1)}`;
  const at = `${tip[0].toFixed(1)} ${tip[1].toFixed(1)}`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22V13L${at}M${wing(0.65)}L${at}L${wing(-0.65)}"/></svg>`;
}

const side = (angle: number): string => (angle > 0.5 ? 'Lewo' : angle < -0.5 ? 'Prawo' : 'Prosto');

/**
 * The turbo trainer on screen (desktop only): the button and pairing panel, watts and cadence on
 * the bike computer, and the exits of the junction ahead.
 */
export class TrainerHud {
  public onChoose?: (index: number) => void;

  private readonly button = el('button', 'help-btn trainer-btn');
  private readonly modal = el('div', 'help-modal trainer-modal hidden');
  private readonly status = el('p', 'trainer-status');
  private readonly live = el('div', 'trainer-live');
  private readonly action = el('button');
  private readonly data = el('div', 'trainer-data');
  private readonly turns = el('div', 'trainer-turns');
  private readonly readings: Array<{ watts: HTMLElement; rpm: HTMLElement }> = [];
  private shownExits: RideChoice['exits'] | null = null;
  private shownChosen = -1;
  private lastWatts = -1;
  private lastRpm: number | null = -1;

  constructor(private readonly trainer: BluetoothTrainer) {
    this.button.type = this.action.type = 'button';
    this.button.innerHTML = `${moverIconSvg('roadbike')}<span>Trener</span>`;
    document.querySelector('.hud-top-right')!.append(this.button);

    const card = el('div', 'help-card trainer-card');
    const close = el('button', 'trainer-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Zamknij');
    card.append(close, el('h3', '', 'TRENER'), this.status, this.live, this.action);
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Trener');
    this.modal.append(card);
    const hud = document.getElementById('hud')!;
    hud.append(this.modal, this.turns);
    this.turns.hidden = this.data.hidden = true;
    document.querySelector('.hud-bottom-right')!.append(this.data);
    this.addReadings(this.live);
    this.addReadings(this.data);

    this.button.addEventListener('click', () => {
      this.button.blur(); // keep Space / Enter for riding, not for pressing the button again
      this.setOpen(true);
      if (trainer.state === 'idle') void trainer.pair();
    });
    this.action.addEventListener('click', () => {
      if (trainer.paired) trainer.disconnect();
      else void trainer.pair();
    });
    close.addEventListener('click', () => this.setOpen(false));
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.setOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') this.setOpen(false);
    });
    this.refresh();
  }

  public get isOpen(): boolean {
    return !this.modal.classList.contains('hidden');
  }

  public setOpen(open: boolean): void {
    this.modal.classList.toggle('hidden', !open);
    if (!open && (this.trainer.state === 'choosing' || this.trainer.state === 'connecting')) this.trainer.disconnect();
    this.refresh();
  }

  /** The panel and the button follow the trainer's state. */
  public refresh(): void {
    const { state, name, error, paired } = this.trainer;
    this.button.dataset.state = state;
    const supported = BluetoothTrainer.supported;
    const text = !supported ? 'Bluetooth działa w Chrome i Edge'
      : state === 'choosing' ? 'Szukam…'
      : state === 'connecting' ? `Łączę: ${name}`
      : state === 'lost' ? `Wznawiam: ${name}`
      : state === 'connected' ? name
      : error;
    this.status.textContent = text;
    this.status.classList.toggle('bad', state === 'idle' && text !== '');
    this.live.hidden = !paired;
    this.action.hidden = !supported || state === 'choosing' || state === 'connecting';
    this.action.textContent = paired ? 'ROZŁĄCZ' : 'PARUJ';
    this.action.classList.toggle('quiet', paired);
  }

  /** Once a frame. `choice`: the exits of the junction ahead while they can be picked. */
  public update(riding: boolean, choice: RideChoice | null): void {
    if (this.data.hidden === riding) this.data.hidden = !riding;
    if (this.trainer.paired) {
      const watts = Math.round(this.trainer.power);
      const cadence = this.trainer.cadence;
      const rpm = cadence === null ? null : Math.round(cadence);
      if (watts !== this.lastWatts) for (const r of this.readings) r.watts.textContent = String(watts);
      if (rpm !== this.lastRpm) for (const r of this.readings) r.rpm.textContent = rpm === null ? '–' : String(rpm);
      this.lastWatts = watts;
      this.lastRpm = rpm;
    }
    const exits = riding && choice ? choice.exits : null;
    if (exits !== this.shownExits) {
      this.shownExits = exits;
      this.shownChosen = -1;
      this.turns.hidden = exits === null;
      this.turns.replaceChildren(...(exits ?? []).map((exit, i) => {
        const b = el('button', 'trainer-turn');
        b.type = 'button';
        b.innerHTML = arrowSvg(exit.angle);
        b.append(el('b', '', side(exit.angle)), el('small', '', exit.name));
        b.addEventListener('click', () => {
          b.blur();
          this.onChoose?.(i);
        });
        return b;
      }));
    }
    if (choice && exits && choice.chosen !== this.shownChosen) {
      this.shownChosen = choice.chosen;
      [...this.turns.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === choice.chosen)));
    }
  }

  private addReadings(into: HTMLElement): void {
    const cell = (unit: string): HTMLElement => {
      const value = el('b', '', '0');
      const box = el('span');
      box.append(value, el('i', '', unit));
      into.append(box);
      return value;
    };
    this.readings.push({ watts: cell('W'), rpm: cell('RPM') });
  }
}
