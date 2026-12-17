import type { BikeInput } from '../vehicle/BikePhysics';
import type { HudVehicleMode } from './HudManager';

/** Pointer-owned controls: releasing one thumb never releases the other thumb. */
export class MobileControls {
  public onAction?: (code: string) => void;
  /** Where the menu's way back leads now (its button says so). */
  public homeLabel?: () => string;
  private readonly root = document.getElementById('mobile-controls')!;
  private readonly menu = document.getElementById('mobile-menu')!;
  private readonly primary = document.getElementById('mobile-throttle')!;
  private readonly secondary = document.getElementById('mobile-brake')!;
  private readonly auxiliary = document.getElementById('mobile-aux')!;
  private readonly interact = document.getElementById('mobile-interact') as HTMLButtonElement;
  private readonly home = document.querySelector<HTMLElement>('#mobile-menu [data-mobile-action="Backspace"]')!;
  private readonly more = document.getElementById('mobile-more')!;
  private readonly media = matchMedia('(pointer: coarse), (max-width: 700px)');
  private readonly held = new Map<number, string>();
  private throttle = 0;
  private mode: HudVehicleMode = 'car';
  private enabled = false;
  private swimming = false;
  private blocked = false;
  private jumping = false;
  private seated = false;
  private pedalFill = 0;
  private interactionLabel = '';

  constructor() {
    const refresh = (): void => {
      this.enabled = this.media.matches;
      document.documentElement.classList.toggle('touch-ui', this.enabled);
      this.reset();
      this.closeMenu();
    };
    this.media.addEventListener('change', refresh);
    refresh();
    this.root.addEventListener('contextmenu', e => e.preventDefault());
    this.root.querySelectorAll<HTMLElement>('[data-hold]').forEach(button => {
      button.addEventListener('pointerdown', e => {
        if (!this.enabled || this.blocked || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.preventDefault();
        button.setPointerCapture(e.pointerId);
        this.held.set(e.pointerId, button.dataset.hold!);
        button.classList.add('pressed');
      });
      const release = (e: PointerEvent): void => {
        this.held.delete(e.pointerId);
        if (![...this.held.values()].includes(button.dataset.hold!)) button.classList.remove('pressed');
        // Pedal release is immediate, so lifting a finger cannot leave residual drive.
        if (button === this.primary && ![...this.held.values()].includes('throttle')) this.throttle = 0;
      };
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', release);
    });
    document.querySelectorAll<HTMLElement>('[data-mobile-action]').forEach(button => {
      button.addEventListener('click', () => {
        this.reset();
        this.closeMenu();
        this.onAction?.(button.dataset.mobileAction!);
        button.blur();
      });
    });
    this.more.addEventListener('click', () => {
      this.reset();
      const open = this.menu.hidden;
      if (open && this.homeLabel) this.home.textContent = this.homeLabel();
      this.menu.hidden = !open;
      this.more.setAttribute('aria-expanded', String(open));
      if (open) document.getElementById('mobile-menu-close')!.focus();
    });
    document.getElementById('mobile-menu-close')!.addEventListener('click', () => { this.closeMenu(); this.more.focus(); });
    this.menu.addEventListener('click', e => { if (e.target === this.menu) this.closeMenu(); });
    window.addEventListener('keydown', e => {
      if (!this.menuOpen) return;
      if (e.code === 'Escape') { this.closeMenu(); this.more.focus(); }
      if (e.code === 'Tab') {
        const buttons = [...this.menu.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.getClientRects().length > 0);
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    window.addEventListener('blur', () => this.reset());
    window.addEventListener('resize', () => this.reset());
    document.addEventListener('visibilitychange', () => this.reset());
    this.setMode('car');
  }

  public get isEnabled(): boolean { return this.enabled; }
  public get menuOpen(): boolean { return !this.menu.hidden; }
  private closeMenu(): void { this.menu.hidden = true; this.more.setAttribute('aria-expanded', 'false'); }

  public reset(): void {
    this.held.clear();
    this.throttle = 0;
    this.root.querySelectorAll('.pressed').forEach(button => button.classList.remove('pressed'));
    if (this.pedalFill !== 0) this.primary.style.setProperty('--pedal-fill', '0%');
    this.pedalFill = 0;
  }

  public setMode(mode: HudVehicleMode): void {
    this.reset();
    this.closeMenu();
    this.mode = mode;
    document.documentElement.dataset.vehicle = mode;
    const bike = mode === 'roadbike' || mode === 'mtb';
    this.primary.setAttribute('aria-label', mode === 'foot' ? 'Idź' : bike ? 'Pedałuj' : 'Gaz');
    this.secondary.setAttribute('aria-label', mode === 'foot' ? 'Cofnij' : 'Hamulec i wsteczny');
    this.setAuxiliary(mode === 'car' ? 'handbrake' : 'boost', mode === 'car' ? 'Hamulec ręczny' : mode === 'foot' ? 'Bieg' : 'Sprint');
    this.auxiliary.hidden = mode === 'boat';
    this.updateContext(false, null);
  }

  /** The middle button is icon-only: which icon it shows, and its name for screen readers. */
  private setAuxiliary(icon: 'handbrake' | 'boost', name: string): void {
    this.auxiliary.dataset.icon = icon;
    this.auxiliary.setAttribute('aria-label', name);
  }

  /**
   * A jump carries the player (main.ts relocate()): the mover is held and nobody can get in or
   * out, so the pedals, the steering, the middle button and the button to get out or in are
   * not offered; they come back when the jump ends. The map, the camera and the menu stay (a
   * jump from the map takes over the one under way).
   */
  public setJumping(on: boolean): void {
    if (on === this.jumping) return;
    this.jumping = on;
    this.root.classList.toggle('jumping', on);
    if (on) this.reset();
  }

  /** The player sits: only the button to get up is offered, no pedals or steering. */
  public setSeated(on: boolean): void {
    if (on === this.seated) return;
    this.seated = on;
    this.root.classList.toggle('seated', on);
    if (on) this.reset();
  }

  private trainer = false;

  /** Riding on the turbo trainer: the legs drive, so the pedal, the sprint and leaning are not offered. */
  public setTrainer(on: boolean): void {
    if (on === this.trainer) return;
    this.trainer = on;
    this.root.classList.toggle('trainer', on);
    this.reset();
  }

  /** What the touch layer offers now, for the debug API. */
  public get offered(): { jumping: boolean; drive: boolean; interact: string | null } {
    return { jumping: this.jumping, drive: this.enabled && !this.jumping && !this.seated, interact: this.enabled && !this.jumping && this.interactionLabel ? this.interactionLabel : null };
  }

  /**
   * `canLeave`: in a vehicle, whether it stands still enough to get out of. The button to
   * leave it is offered only then: at speed it would be a button that does nothing.
   */
  public updateContext(swimming: boolean, prompt: string | null, canLeave = true): void {
    if (this.mode === 'foot' && swimming !== this.swimming) {
      this.primary.setAttribute('aria-label', swimming ? 'Płyń' : 'Idź');
      this.setAuxiliary('boost', swimming ? 'Płyń szybciej' : 'Bieg');
    }
    this.swimming = swimming;
    const hint = prompt?.replace(/^[^:]+:\s*/, '');
    const label = this.mode === 'foot' ? hint ?? ''
      : !canLeave ? ''
      : hint ?? (this.mode === 'car' ? 'Wysiądź' : this.mode === 'boat' ? 'Opuść łódź' : 'Zsiądź');
    if (this.interactionLabel !== label) {
      this.interact.hidden = !label;
      this.interact.textContent = label;
      this.interactionLabel = label;
    }
  }

  public readInput(dt: number, blocked: boolean): BikeInput {
    const wasBlocked = this.blocked;
    this.blocked = blocked || this.menuOpen || !this.enabled;
    if (this.blocked) {
      if (!wasBlocked) this.reset();
      return { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false, pitch: 0 };
    }
    const holds = new Set(this.held.values());
    const sprintMove = this.mode !== 'car' && this.mode !== 'boat' && holds.has('aux');
    const target = holds.has('throttle') || sprintMove ? 1 : 0;
    // Mobile pedals build load over a fraction of a second; braking wins over gas.
    const brake = holds.has('brake') ? 1 : 0;
    this.throttle = brake > 0 ? 0 : this.throttle + (target - this.throttle) * (1 - Math.exp(-dt / .18));
    if (target <= 0) this.throttle = 0;
    const fill = Math.round(this.throttle * 100);
    if (fill !== this.pedalFill) this.primary.style.setProperty('--pedal-fill', `${fill}%`);
    this.pedalFill = fill;
    return {
      throttle: this.throttle, brake,
      // Keyboard convention: +1 left, -1 right; holding both keys cancels out.
      steer: (holds.has('steer-left') ? 1 : 0) - (holds.has('steer-right') ? 1 : 0),
      handbrake: this.mode === 'car' && holds.has('aux'),
      sprint: this.mode !== 'car' && this.mode !== 'boat' && holds.has('aux'),
      pitch: (holds.has('lean-back') ? 1 : 0) - (holds.has('lean-forward') ? 1 : 0),
    };
  }
}
