/**
 * Analog speedometer modelled on the Nissan Skyline GT-R (BNR34) cluster:
 * black face, white italic numerals, extended 0-240 km/h scale that starts at
 * 7 o'clock and ends at 3 o'clock, red needle and an LCD odometer below the hub.
 */
const MAX_KMH = 240;
const START_ANGLE = (120 * Math.PI) / 180; // 7 o'clock (canvas angles, clockwise from +x)
const SWEEP = (240 * Math.PI) / 180; // ends at 3 o'clock
const NUMERAL_FONT = "italic 800 {px}px 'Helvetica Neue', Helvetica, Arial, sans-serif";
const LCD_FONT = "700 {px}px ui-monospace, SFMono-Regular, Menlo, monospace";

export class SkylineGauge {
  private ctx: CanvasRenderingContext2D;
  private size: number;
  private faces = new Map<boolean, HTMLCanvasElement>();
  private needleKmh = 0;
  private odometerKm = 87412.6;
  private lastTime = performance.now();

  constructor(private canvas: HTMLCanvasElement) {
    const cssSize = canvas.width;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
    canvas.width = Math.round(cssSize * dpr);
    canvas.height = Math.round(cssSize * dpr);
    this.size = canvas.width;
    this.ctx = canvas.getContext('2d')!;
  }

  /** Avoid a huge odometer jump after the gauge was hidden (e.g. while cycling). */
  public resetClock(): void {
    this.lastTime = performance.now();
  }

  public update(speedKmh: number, gear: string, illuminated: boolean): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;

    this.odometerKm += (speedKmh * dt) / 3600;
    // Damped needle, like a real stepper-driven gauge
    this.needleKmh += (speedKmh - this.needleKmh) * Math.min(1, dt * 9);

    const ctx = this.ctx;
    const s = this.size;
    const c = s / 2;
    const r = s / 2;

    ctx.clearRect(0, 0, s, s);
    ctx.drawImage(this.getFace(illuminated), 0, 0);
    this.drawLcd(ctx, c, r, gear, illuminated);
    this.drawNeedle(ctx, c, r);
  }

  private getFace(illuminated: boolean): HTMLCanvasElement {
    let face = this.faces.get(illuminated);
    if (!face) {
      face = document.createElement('canvas');
      face.width = this.size;
      face.height = this.size;
      this.drawFace(face.getContext('2d')!, illuminated);
      this.faces.set(illuminated, face);
    }
    return face;
  }

  private drawFace(ctx: CanvasRenderingContext2D, illuminated: boolean): void {
    const s = this.size;
    const c = s / 2;
    const r = s / 2;

    // Bezel ring
    const bezel = ctx.createLinearGradient(0, 0, s, s);
    bezel.addColorStop(0, '#5b6068');
    bezel.addColorStop(0.5, '#16181c');
    bezel.addColorStop(1, '#3c4047');
    ctx.fillStyle = bezel;
    ctx.beginPath();
    ctx.arc(c, c, r * 0.99, 0, Math.PI * 2);
    ctx.fill();

    // Matte black dial
    const dial = ctx.createRadialGradient(c, c * 0.8, r * 0.1, c, c, r * 0.94);
    dial.addColorStop(0, '#191b1f');
    dial.addColorStop(1, '#050506');
    ctx.fillStyle = dial;
    ctx.beginPath();
    ctx.arc(c, c, r * 0.93, 0, Math.PI * 2);
    ctx.fill();

    const ink = illuminated ? '#fff6e0' : '#f2f2ee';
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    if (illuminated) {
      ctx.shadowColor = 'rgba(255, 214, 150, 0.75)';
      ctx.shadowBlur = r * 0.035;
    }

    // Scale: major every 20, medium every 10, fine every 5
    ctx.lineCap = 'butt';
    for (let kmh = 0; kmh <= MAX_KMH; kmh += 5) {
      const a = START_ANGLE + (kmh / MAX_KMH) * SWEEP;
      const major = kmh % 20 === 0;
      const medium = kmh % 10 === 0;
      const outer = r * 0.89;
      const inner = r * (major ? 0.77 : medium ? 0.81 : 0.85);
      ctx.lineWidth = r * (major ? 0.034 : medium ? 0.02 : 0.011);
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * outer, c + Math.sin(a) * outer);
      ctx.lineTo(c + Math.cos(a) * inner, c + Math.sin(a) * inner);
      ctx.stroke();
    }

    // Numerals: every 20 km/h the next one is a 20-degree step along the numeral circle,
    // so the widest numeral (a three-digit one) must not outgrow that chord or neighbours
    // collide — 140/160 did. Pick the largest font that still leaves a gap, since font
    // metrics differ per platform; also keep one shared radius, the old inner circle for
    // kmh >= 100 tightened the chord exactly where the numerals are widest.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const numeralR = r * 0.62;
    const numeralRoom = 2 * numeralR * Math.sin(Math.PI / 18) - r * 0.02; // chord minus a gap
    const inkWidth = (text: string): number => {
      const m = ctx.measureText(text);
      return m.actualBoundingBoxLeft + m.actualBoundingBoxRight; // italic overhang included
    };
    let numeralPx = Math.round(r * 0.135);
    for (; numeralPx > 8; numeralPx--) {
      ctx.font = NUMERAL_FONT.replace('{px}', String(numeralPx));
      let widest = 0;
      for (let kmh = 100; kmh <= MAX_KMH; kmh += 20) widest = Math.max(widest, inkWidth(String(kmh)));
      if (widest <= numeralRoom) break;
    }
    for (let kmh = 0; kmh <= MAX_KMH; kmh += 20) {
      const a = START_ANGLE + (kmh / MAX_KMH) * SWEEP;
      ctx.fillText(String(kmh), c + Math.cos(a) * numeralR, c + Math.sin(a) * numeralR);
    }

    // Unit label
    ctx.font = NUMERAL_FONT.replace('{px}', String(Math.round(r * 0.1)));
    ctx.fillText('km/h', c, c - r * 0.3);
    ctx.shadowBlur = 0;
  }

  private drawLcd(
    ctx: CanvasRenderingContext2D,
    c: number,
    r: number,
    gear: string,
    illuminated: boolean
  ): void {
    const bg = illuminated ? '#e8a13a' : '#a3ad94';
    const ink = '#161a10';
    const y = c + r * 0.37;
    const h = r * 0.19;

    const box = (x: number, w: number, text: string): void => {
      ctx.fillStyle = '#000';
      ctx.fillRect(x - r * 0.012, y - r * 0.012, w + r * 0.024, h + r * 0.024);
      ctx.fillStyle = bg;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = ink;
      ctx.fillText(text, x + w / 2, y + h / 2 + r * 0.008);
    };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = LCD_FONT.replace('{px}', String(Math.round(r * 0.11)));
    box(c - r * 0.15, r * 0.58, this.odometerKm.toFixed(1).padStart(8, '0'));
    ctx.font = LCD_FONT.replace('{px}', String(Math.round(r * 0.15)));
    box(c + r * 0.48, r * 0.18, gear);
  }

  private drawNeedle(ctx: CanvasRenderingContext2D, c: number, r: number): void {
    const kmh = Math.max(0, Math.min(MAX_KMH + 4, this.needleKmh));
    const a = START_ANGLE + (kmh / MAX_KMH) * SWEEP;

    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(a);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = r * 0.05;
    ctx.shadowOffsetY = r * 0.02;
    ctx.fillStyle = '#ff3a1c';
    ctx.beginPath();
    ctx.moveTo(-r * 0.2, -r * 0.03);
    ctx.lineTo(r * 0.84, -r * 0.008);
    ctx.lineTo(r * 0.84, r * 0.008);
    ctx.lineTo(-r * 0.2, r * 0.03);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Hub cap
    const hub = ctx.createRadialGradient(c - r * 0.04, c - r * 0.05, 0, c, c, r * 0.14);
    hub.addColorStop(0, '#3a3d44');
    hub.addColorStop(1, '#08090b');
    ctx.fillStyle = hub;
    ctx.beginPath();
    ctx.arc(c, c, r * 0.13, 0, Math.PI * 2);
    ctx.fill();
  }
}
