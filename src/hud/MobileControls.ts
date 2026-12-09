import type { BikeInput } from '../vehicle/BikePhysics';
import type { HudVehicleMode } from './HudManager';

const clamp = (n: number): number => Math.max(-1, Math.min(1, n));

/** Pointer-owned controls: releasing one thumb never releases the other thumb. */
export class MobileControls {
  public onAction?: (code: string) => void;
  private readonly root = document.getElementById('mobile-controls')!;
  private readonly menu = document.getElementById('mobile-menu')!;
  private readonly pad = document.getElementById('mobile-steer')!;
  private readonly primary = document.getElementById('mobile-throttle')!;
  private readonly secondary = document.getElementById('mobile-brake')!;
  private readonly auxiliary = document.getElementById('mobile-aux')!;
  private readonly interact = document.getElementById('mobile-interact') as HTMLButtonElement;
  private readonly more = document.getElementById('mobile-more')!;
  private readonly media = matchMedia('(pointer: coarse), (max-width: 700px)');
  private readonly held = new Map<number, string>();
  private steeringPointer: number | null = null;
  private steer = 0;
  private walk = 0;
  private throttle = 0;
  private mode: HudVehicleMode = 'car';
  private enabled = false;
  private swimming = false;
  private blocked = false;
  private pedalFill = 0;
  private interactionLabel = '';
  private introPhase: 'closed' | 'opening' | 'open' | null = null;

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
    const move = (e: PointerEvent): void => {
      const rect = this.pad.getBoundingClientRect();
      const x = clamp((e.clientX - rect.left - rect.width / 2) / (rect.width * .37));
      const y = this.mode === 'foot' ? clamp((e.clientY - rect.top - rect.height / 2) / (rect.height * .37)) : 0;
      this.steer = Math.abs(x) < .1 ? 0 : -x;
      this.walk = Math.abs(y) < .15 ? 0 : -y;
      this.pad.style.setProperty('--thumb-x', `${x * 34}px`);
      this.pad.style.setProperty('--thumb-y', `${y * 30}px`);
    };
    this.pad.addEventListener('pointerdown', e => {
      if (!this.enabled || this.blocked || this.steeringPointer !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      this.steeringPointer = e.pointerId;
      this.pad.setPointerCapture(e.pointerId);
      this.pad.classList.add('pressed');
      move(e);
    });
    this.pad.addEventListener('pointermove', e => { if (e.pointerId === this.steeringPointer) move(e); });
    const releasePad = (e: PointerEvent): void => {
      if (e.pointerId !== this.steeringPointer) return;
      this.steeringPointer = null;
      this.steer = this.walk = 0;
      this.pad.classList.remove('pressed');
      this.pad.style.setProperty('--thumb-x', '0px');
      this.pad.style.setProperty('--thumb-y', '0px');
    };
    this.pad.addEventListener('pointerup', releasePad);
    this.pad.addEventListener('pointercancel', releasePad);
    this.pad.addEventListener('lostpointercapture', releasePad);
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

  public setIntroPhase(phase: 'closed' | 'opening' | 'open' | null): void {
    if (phase === this.introPhase) return;
    this.introPhase = phase;
    const indicator = document.getElementById('mobile-intro')!;
    indicator.hidden = phase === null;
    if (!phase) return;
    indicator.dataset.phase = phase;
    const labels = {
      closed: ['Przejazd zamknięty', 'Poczekaj, aż przejedzie pociąg.'],
      opening: ['Szlabany się podnoszą', 'Jeszcze chwila — zaraz ruszamy.'],
      open: ['Droga wolna', 'Przytrzymaj GAZ i przejedź przez przejazd.'],
    };
    document.getElementById('mobile-intro-title')!.textContent = labels[phase][0];
    document.getElementById('mobile-intro-hint')!.textContent = labels[phase][1];
  }

  public reset(): void {
    this.held.clear();
    this.steeringPointer = null;
    this.steer = this.walk = this.throttle = 0;
    this.root.querySelectorAll('.pressed').forEach(button => button.classList.remove('pressed'));
    this.pad.style.setProperty('--thumb-x', '0px');
    this.pad.style.setProperty('--thumb-y', '0px');
    if (this.pedalFill !== 0) this.primary.style.setProperty('--pedal-fill', '0%');
    this.pedalFill = 0;
  }

  public setMode(mode: HudVehicleMode): void {
    this.reset();
    this.closeMenu();
    this.mode = mode;
    document.documentElement.dataset.vehicle = mode;
    const bike = mode === 'roadbike' || mode === 'mtb';
    this.primary.querySelector('span')!.textContent = mode === 'foot' ? 'IDŹ' : bike ? 'PEDAŁUJ' : 'GAZ';
    this.secondary.querySelector('span')!.textContent = mode === 'foot' ? 'COFNIJ' : 'HAMUJ / R';
    this.auxiliary.querySelector('span')!.textContent = mode === 'car' ? 'RĘCZNY' : mode === 'foot' ? 'BIEG' : 'SPRINT';
    this.auxiliary.hidden = mode === 'boat';
    this.pad.setAttribute('aria-label', mode === 'foot' ? 'Ruch i obrót: przesuń kciuk' : 'Skręt: przesuń kciuk w lewo lub prawo');
    this.updateContext(false, null);
  }

  public updateContext(swimming: boolean, prompt: string | null): void {
    if (this.mode === 'foot' && swimming !== this.swimming) {
      this.primary.querySelector('span')!.textContent = swimming ? 'PŁYŃ' : 'IDŹ';
      this.auxiliary.querySelector('span')!.textContent = swimming ? 'SZYBCIEJ' : 'BIEG';
    }
    this.swimming = swimming;
    const label = prompt?.replace(/^[^:]+:\s*/, '') ?? (this.mode === 'car' ? 'Wysiądź' : this.mode === 'foot' ? '' : this.mode === 'boat' ? 'Opuść łódź' : 'Zsiądź');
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
    const target = Math.max(holds.has('throttle') || sprintMove ? 1 : 0, this.walk);
    // Mobile pedals build load over a fraction of a second; braking wins over gas.
    const brake = holds.has('brake') ? 1 : Math.max(0, -this.walk);
    this.throttle = brake > 0 ? 0 : this.throttle + (target - this.throttle) * (1 - Math.exp(-dt / .18));
    if (target <= 0) this.throttle = 0;
    const fill = Math.round(this.throttle * 100);
    if (fill !== this.pedalFill) this.primary.style.setProperty('--pedal-fill', `${fill}%`);
    this.pedalFill = fill;
    return {
      throttle: this.throttle, brake, steer: this.steer,
      handbrake: this.mode === 'car' && holds.has('aux'),
      sprint: this.mode !== 'car' && this.mode !== 'boat' && holds.has('aux'),
      pitch: (holds.has('lean-back') ? 1 : 0) - (holds.has('lean-forward') ? 1 : 0),
    };
  }
}
