/**
 * Fits a name into the HUD street plate the way a real plate does: the full name when it
 * fits, otherwise the shortened spellings real plates use ("Kard. S. Wyszyńskiego"), and
 * only then a smaller letter (never below 72 %). The ellipsis in CSS is the last resort.
 * Measures the element itself, so it is right for every layout (desktop, portrait,
 * landscape); refits when the window changes size or the HUD was hidden at the time.
 */
const MIN_SCALE = 0.72;

export class PlateNameFitter {
  private forms: string[] = [];
  private pending = false;

  constructor(private readonly el: HTMLElement) {
    window.addEventListener('resize', () => {
      this.pending = this.forms.length > 0;
    });
  }

  /** New name: its spellings, longest first. */
  public set(forms: string[]): void {
    this.forms = forms;
    this.pending = !this.fit();
  }

  /** Call once a frame: refits only after a resize or when the last fit had no layout. */
  public tick(): void {
    if (this.pending) this.pending = !this.fit();
  }

  /** False when the element has no layout yet (hidden HUD): try again later. */
  private fit(): boolean {
    const el = this.el;
    el.style.fontSize = '';
    el.textContent = this.forms[0] ?? '';
    if (el.clientWidth === 0) return false;
    for (const form of this.forms) {
      el.textContent = form;
      if (el.scrollWidth <= el.clientWidth + 0.5) return true;
    }
    const base = parseFloat(getComputedStyle(el).fontSize);
    const scale = Math.max(MIN_SCALE, (el.clientWidth / el.scrollWidth) * 0.98);
    el.style.fontSize = `${(base * scale).toFixed(1)}px`;
    return true;
  }
}
