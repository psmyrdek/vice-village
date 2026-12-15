/**
 * Looking around: the player turns the camera by dragging over the 3D view, with the right mouse
 * button on a computer, with a finger that is on no button on a phone (the other thumb keeps its
 * pedal). It gives an offset from the camera's usual place behind the mover, in radians; main.ts
 * adds it to whichever camera is on. Let go while standing and it stays; once the mover drives
 * or walks on, it eases back behind it.
 */
const HOLD = 1.1;
const RETURN_RATE = 2.6;
const FOLLOW_RATE = 20;
/** Radians for a drag across the shorter side of the window. */
const MOUSE_TURN = 3.6;
const TOUCH_TURN = 2.9;

const wrap = (a: number): number => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export class CameraLook {
  /** Turn to the left (+) or right, like a heading. */
  public yaw = 0;
  /** Down (+) or up. */
  public pitch = 0;
  private yawTo = 0;
  private pitchTo = 0;
  private pointer: { id: number; x: number; y: number; button: number } | null = null;
  private idle = 0;

  /** `allowed`: whether a drag may start now (no map, menu, jump, intro...). */
  constructor(private readonly view: HTMLElement, private readonly allowed: () => boolean) {
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    view.addEventListener('pointerdown', (e) => {
      const mouse = e.pointerType === 'mouse';
      // (Ctrl + click is the right button of a one-button Mac mouse)
      if (this.pointer || (mouse && e.button !== 2 && !(e.button === 0 && e.ctrlKey)) || !this.allowed()) return;
      e.preventDefault();
      this.pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, button: mouse ? (e.button === 2 ? 2 : 1) : 0 };
      view.setPointerCapture(e.pointerId);
      if (mouse) view.style.cursor = 'grabbing';
    });
    view.addEventListener('pointermove', (e) => {
      const p = this.pointer;
      if (!p || p.id !== e.pointerId) return;
      // The mouse button went up where the window could not see it
      if (p.button && !(e.buttons & p.button)) {
        this.release();
        return;
      }
      const k = (p.button ? MOUSE_TURN : TOUCH_TURN) / Math.min(window.innerWidth, window.innerHeight);
      this.yawTo -= (e.clientX - p.x) * k;
      this.pitchTo = clamp(this.pitchTo + (e.clientY - p.y) * k * 0.7, -1.1, 1.2);
      p.x = e.clientX;
      p.y = e.clientY;
      this.idle = 0;
    });
    const end = (e: PointerEvent): void => {
      if (this.pointer?.id === e.pointerId) this.release();
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) view.addEventListener(type, end);
    window.addEventListener('blur', () => this.release());
  }

  public get dragging(): boolean {
    return this.pointer !== null;
  }

  private release(): void {
    this.pointer = null;
    this.idle = 0;
    this.view.style.cursor = '';
  }

  /** Back behind the mover at once (another vehicle, a jump, another camera). */
  public reset(): void {
    this.release();
    this.yaw = this.yawTo = this.pitch = this.pitchTo = 0;
  }

  /**
   * One frame. `moving`: going forward, so the view should come back. `reach`: how far the head
   * turns in a camera on board (Infinity: the camera goes all the way round).
   */
  public update(dt: number, moving: boolean, reach: number): void {
    if (!this.allowed()) {
      if (this.pointer || this.yawTo || this.pitchTo) this.reset();
      return;
    }
    if (reach < Math.PI) this.yawTo = clamp(this.yawTo, -reach, reach);
    if (!this.pointer) {
      this.idle += dt;
      if (moving && this.idle > HOLD) {
        // The short way round, after however many turns
        const turns = this.yawTo - wrap(this.yawTo);
        this.yawTo -= turns;
        this.yaw -= turns;
        const k = Math.exp(-dt * RETURN_RATE);
        this.yawTo = Math.abs(this.yawTo) < 0.002 ? 0 : this.yawTo * k;
        this.pitchTo = Math.abs(this.pitchTo) < 0.002 ? 0 : this.pitchTo * k;
      }
    }
    const f = 1 - Math.exp(-dt * FOLLOW_RATE);
    this.yaw += (this.yawTo - this.yaw) * f;
    this.pitch += (this.pitchTo - this.pitch) * f;
    if (!this.yawTo && Math.abs(this.yaw) < 1e-4) this.yaw = 0;
    if (!this.pitchTo && Math.abs(this.pitch) < 1e-4) this.pitch = 0;
  }
}
