import type { RideChoice } from '../vehicle/RideGuide';
import { BluetoothTrainer } from '../trainer/BluetoothTrainer';
import type { HeartRateMonitor } from '../trainer/HeartRateMonitor';
import type { RideInfo, RideRecorder } from '../trainer/RideRecorder';
import './trainer.css';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
};

/** An arrow bending `angle` radians off straight ahead (+ = left). */
function arrowSvg(angle: number): string {
  // Back past the side: the shaft stands off to the other side and goes up first, like a hairpin
  const back = Math.max(0, Math.abs(angle) - 1.9) / (Math.PI - 1.9);
  const foot = 12 + Math.sign(angle) * 4.5 * Math.min(1, back * 4);
  const top = 13 - 6 * Math.min(1, back * 4);
  const x = -Math.sin(angle) * 8.5;
  const y = -Math.cos(angle) * 8.5;
  const tip = back > 0 ? [foot - Math.sign(angle) * 9, top + 4 + 5 * back] : [12 + x, 13 + y];
  const along = back > 0 ? Math.atan2(foot - tip[0], top - tip[1]) : angle;
  const wing = (a: number): string => `${(tip[0] + Math.sin(along + a) * 5).toFixed(1)} ${(tip[1] + Math.cos(along + a) * 5).toFixed(1)}`;
  const at = `${tip[0].toFixed(1)} ${tip[1].toFixed(1)}`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M${foot.toFixed(1)} 22V${top.toFixed(1)}L${at}M${wing(0.65)}L${at}L${wing(-0.65)}"/></svg>`;
}

const MEDAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 2.5l3.3 6.6 M16.8 2.5l-3.3 6.6 M7.2 2.5h9.6"/><circle cx="12" cy="15.3" r="6.2"/><path d="M12 12.1l1 2 2.2.3-1.6 1.5.4 2.2-2-1-2 1 .4-2.2-1.6-1.5 2.2-.3z"/></svg>';

const clock = (seconds: number): string => {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(Math.floor(seconds) % 60)}`;
};

const side = (angle: number): string => (angle > 0.5 ? 'Lewo' : angle < -0.5 ? 'Prawo' : 'Prosto');

/**
 * The turbo trainer on screen (desktop only): the button and pairing panel, watts and cadence on
 * the bike computer (with the heart rate when a sensor is paired), the exits of the junction ahead, and the recorded rides to download.
 */
export class TrainerHud {
  public onChoose?: (index: number) => void;
  public onFileFailed?: () => void;

  private readonly button = el('button', 'help-btn trainer-btn');
  /** The heart rate beside the icon, while a sensor is paired. */
  private readonly pulse = el('b', 'trainer-pulse');
  private readonly modal = el('div', 'help-modal trainer-modal hidden');
  private readonly status = el('p', 'trainer-status');
  private readonly live = el('div', 'trainer-live');
  private readonly action = el('button');
  /** Three steps shown before the browser's device list opens, with the button that opens it. */
  private readonly steps = el('div', 'trainer-steps');
  private readonly devices = el('div');
  /** The third step: how to steer, which differs between a keyboard and a touch screen. */
  private readonly steerStep = el('li');
  private readonly heartStatus = el('p', 'trainer-status');
  private readonly heartAction = el('button');
  private readonly time = el('b', '', '0:00');
  private readonly ridesBox = el('div', 'trainer-rides');
  private readonly ridesList = el('ul');
  private readonly data = el('div', 'trainer-data');
  private readonly turns = el('div', 'trainer-turns');
  private readonly readings: Array<{ watts: HTMLElement; rpm: HTMLElement; bpm: HTMLElement }> = [];
  private shownExits: RideChoice['exits'] | null = null;
  private shownChosen = -1;
  private lastWatts = -1;
  private lastRpm: number | null = -1;
  private lastBpm: number | null = -1;

  constructor(private readonly trainer: BluetoothTrainer, private readonly heart: HeartRateMonitor, private readonly rides: RideRecorder) {
    this.button.type = this.action.type = this.heartAction.type = 'button';
    this.button.innerHTML = MEDAL;
    this.button.append(el('span', 'trainer-label', 'Trening'), this.pulse);
    this.pulse.hidden = true;
    this.button.title = 'Trening';
    document.querySelector('.hud-top-right')!.append(this.button);

    const device = (label: string, status: HTMLElement, action: HTMLElement): HTMLElement => {
      const row = el('div', 'trainer-device');
      row.append(el('b', '', label), status, action);
      return row;
    };
    const card = el('div', 'help-card trainer-card');
    const close = el('button', 'trainer-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Zamknij');
    this.devices.append(device('Trenażer', this.status, this.action), device('Tętno', this.heartStatus, this.heartAction), this.live, this.ridesBox);
    const list = el('ol');
    list.append(el('li', '', 'Podłącz trenażer'), el('li', '', 'Poczekaj, aż przeglądarka go wykryje, i wybierz go z listy'), this.steerStep);
    const search = el('button', '', 'SZUKAJ TRENAŻERA');
    search.type = 'button';
    this.steps.append(list, el('p', 'trainer-go', 'Startujemy, jak zaczniesz kręcić'), search);
    this.steps.hidden = true;
    card.append(close, el('h3', '', 'TRENING'), this.steps, this.devices);
    const strava = el('a', '', 'Strava ↗');
    strava.href = 'https://www.strava.com/upload/select';
    strava.target = '_blank';
    strava.rel = 'noopener noreferrer';
    const head = el('div', 'trainer-rides-head');
    head.append(el('b', '', 'Jazdy'), strava);
    this.ridesBox.append(head, this.ridesList);
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Trening');
    this.modal.append(card);
    const hud = document.getElementById('hud')!;
    hud.append(this.modal, this.turns);
    this.turns.hidden = this.data.hidden = true;
    document.querySelector('.hud-bottom-right')!.append(this.data);
    const time = el('span');
    time.append(this.time, el('i', '', 'CZAS'));
    this.live.append(time);
    this.addReadings(this.live);
    this.addReadings(this.data);

    this.button.addEventListener('click', () => {
      this.button.blur(); // keep Space / Enter for riding, not for pressing the button again
      this.setOpen(true);
    });
    this.action.addEventListener('click', () => {
      if (trainer.paired) {
        trainer.disconnect();
        rides.finish();
      } else this.showSteps(true);
    });
    search.addEventListener('click', () => {
      this.showSteps(false);
      void trainer.pair();
    });
    this.heartAction.addEventListener('click', () => {
      if (heart.paired) heart.disconnect();
      else void heart.pair();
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
    if (!open) this.showSteps(false);
    if (!open && (this.heart.state === 'choosing' || this.heart.state === 'connecting')) this.heart.disconnect();
    if (!open && (this.trainer.state === 'choosing' || this.trainer.state === 'connecting')) this.trainer.disconnect();
    this.refresh();
  }

  private static get touch(): boolean {
    return document.documentElement.classList.contains('touch-ui');
  }

  private showSteps(show: boolean): void {
    this.steerStep.textContent = TrainerHud.touch ? 'Zacznij jechać: skręcasz strzałkami na ekranie' : 'Zacznij jechać: skręcasz myszką albo klawiszami A / D';
    this.steps.hidden = !show;
    this.devices.hidden = show;
  }

  /** The panel and the button follow the trainer's state. */
  public refresh(): void {
    this.button.dataset.state = this.trainer.state;
    const supported = BluetoothTrainer.supported;
    const picking = [this.trainer, this.heart].some((d) => d.state === 'choosing' || d.state === 'connecting');
    const show = ({ state, name, error, paired }: BluetoothTrainer | HeartRateMonitor, status: HTMLElement, action: HTMLElement): void => {
      const text = !supported ? (TrainerHud.touch ? 'Bluetooth działa w Chrome na Androidzie' : 'Bluetooth działa w Chrome i Edge')
        : state === 'choosing' ? 'Szukam…'
        : state === 'connecting' ? `Łączę: ${name}`
        : state === 'lost' ? `Wznawiam: ${name}`
        : state === 'connected' ? name
        : error;
      status.textContent = text;
      status.classList.toggle('bad', state === 'idle' && text !== '');
      // The browser shows one device list at a time
      action.hidden = !supported || picking;
      action.textContent = paired ? 'ROZŁĄCZ' : 'PARUJ';
      action.classList.toggle('quiet', paired);
    };
    show(this.trainer, this.status, this.action);
    show(this.heart, this.heartStatus, this.heartAction);
    this.live.hidden = !this.trainer.paired && !this.heart.paired;
    for (const r of this.readings) r.bpm.parentElement!.hidden = !this.heart.paired;
    this.pulse.hidden = !this.heart.paired;
    for (const cell of [this.time, this.readings[0].watts, this.readings[0].rpm]) cell.parentElement!.hidden = !this.trainer.paired;
    this.refreshRides();
  }

  public refreshRides(): void {
    const { rides } = this.rides;
    this.ridesBox.hidden = rides.length === 0;
    if (!this.isOpen) return;
    // Rows are kept, not rebuilt: the list changes under the pointer during a ride
    while (this.ridesList.children.length > rides.length) this.ridesList.lastElementChild!.remove();
    rides.forEach((ride, i) => {
      let row = this.ridesList.children[i] as HTMLLIElement | undefined;
      if (!row || row.dataset.id !== String(ride.id)) {
        const fresh = this.rideRow(ride);
        if (row) row.replaceWith(fresh);
        else this.ridesList.append(fresh);
        row = fresh;
      }
      const watts = ride.seconds > 0 ? Math.round(ride.joules / ride.seconds) : 0;
      row.querySelector('small')!.textContent = `${(ride.metres / 1000).toFixed(1).replace('.', ',')} km · ${clock(ride.seconds)} · ${watts} W`;
    });
  }

  private rideRow(ride: RideInfo): HTMLLIElement {
    const row = el('li');
    row.dataset.id = String(ride.id);
    const get = el('button', 'quiet', 'Pobierz');
    get.type = 'button';
    get.addEventListener('click', () => {
      get.disabled = true;
      this.rides.file(ride).then((file) => {
        const link = el('a');
        link.href = URL.createObjectURL(file);
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      }).catch((err: unknown) => {
        console.warn('Ride file:', err);
        this.onFileFailed?.();
      }).finally(() => { get.disabled = false; });
    });
    row.append(el('b', '', new Date(ride.id).toLocaleString('pl-PL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })), el('small'), get);
    return row;
  }

  /** Once a frame. `choice`: the exits of the junction ahead while they can be picked; `saddle`: the handlebars fill the bottom of the view. */
  public update(riding: boolean, choice: RideChoice | null, saddle: boolean): void {
    this.turns.classList.toggle('over-bars', saddle);
    if (this.data.hidden === riding) this.data.hidden = !riding;
    if (this.isOpen && this.trainer.paired) {
      const time = clock(this.rides.elapsed).replace(/^0:0?/, '');
      if (time !== this.time.textContent) this.time.textContent = time;
    }
    if (this.trainer.paired) {
      const watts = Math.round(this.trainer.power);
      const cadence = this.trainer.cadence;
      const rpm = cadence === null ? null : Math.round(cadence);
      if (watts !== this.lastWatts) for (const r of this.readings) r.watts.textContent = String(watts);
      if (rpm !== this.lastRpm) for (const r of this.readings) r.rpm.textContent = rpm === null ? '–' : String(rpm);
      this.lastWatts = watts;
      this.lastRpm = rpm;
    }
    if (this.heart.paired && this.heart.bpm !== this.lastBpm) {
      this.lastBpm = this.heart.bpm;
      const bpm = this.lastBpm === null ? '–' : String(this.lastBpm);
      this.pulse.textContent = bpm;
      for (const r of this.readings) r.bpm.textContent = bpm;
    }
    const exits = riding && choice ? choice.exits : null;
    if (exits !== this.shownExits) {
      this.shownExits = exits;
      this.shownChosen = -1;
      this.turns.hidden = exits === null;
      // On a phone the exits take the place of the button to get off
      document.documentElement.classList.toggle('trainer-choosing', exits !== null);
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
    this.turns.classList.toggle('locked', choice !== null && choice.locked);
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
    this.readings.push({ watts: cell('W'), rpm: cell('RPM'), bpm: cell('BPM') });
  }
}
