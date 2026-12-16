import * as THREE from 'three';
import { type RideProfile, PROFILE_AHEAD, PROFILE_BEHIND, PROFILE_STEP } from './rideProfile';

const W = 240;
const H = 320;
const CHART_TOP = 150;
/** Redraws a second: enough for the profile to glide, cheap to upload. */
const FPS = 15;
const OFF = '#0b1016';

/** The colour of a gradient, as head units show a climb: green, yellow, orange, red; blue downhill. */
export function slopeColor(slope: number): string {
  if (slope < -0.02) return '#2f8fd8';
  if (slope < 0.03) return '#3fb56b';
  if (slope < 0.06) return '#e6c02c';
  if (slope < 0.09) return '#ef8427';
  return '#dd3b32';
}

/**
 * The head unit on the handlebars: speed, gradient (and watts on the turbo trainer) over the
 * profile of the road, which glides under a fixed rider: what was ridden on the left, what is
 * coming on the right. Drawn only while the player looks at it (the view from the saddle).
 */
export class BikeComputer {
  public readonly group = new THREE.Group();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private awake = true;
  private wait = 0;
  /** Bottom and height of the chart's window (m), eased so the scale does not jump. */
  private low = NaN;
  private span = 12;

  constructor(body: THREE.Material, width: number, height: number) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;

    const rounded = (w: number, h: number, r: number): THREE.Shape => {
      const s = new THREE.Shape();
      s.moveTo(-w / 2 + r, -h / 2);
      s.lineTo(w / 2 - r, -h / 2).quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
      s.lineTo(w / 2, h / 2 - r).quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
      s.lineTo(-w / 2 + r, h / 2).quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
      s.lineTo(-w / 2, -h / 2 + r).quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
      return s;
    };
    // Lies on its back, the screen up, its top ahead
    const shell = new THREE.Mesh(
      new THREE.ExtrudeGeometry(rounded(width, height, 0.009), { depth: 0.011, bevelSize: 0.0015, bevelThickness: 0.0015, bevelSegments: 2, curveSegments: 5 }),
      body
    );
    shell.position.z = -0.0125;
    shell.castShadow = true;
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(width - 0.008, height - 0.01), new THREE.MeshBasicMaterial({ map: this.texture, color: 0xd8d8d8 }));
    glass.position.z = 0.0006;
    this.group.add(shell, glass);
    this.sleep();
  }

  /** Time for a new picture? Asked once a frame while it is looked at. */
  public due(dt: number): boolean {
    this.wait -= dt;
    if (this.wait > 0) return false;
    this.wait = 1 / FPS;
    return true;
  }

  public show(kmh: number, watts: number | null, profile: RideProfile): void {
    this.awake = true;
    this.draw(kmh, watts, profile);
  }

  /** Screen off: nobody reads it (the view from outside, a parked bike). */
  public sleep(): void {
    if (!this.awake) return;
    this.awake = false;
    this.wait = 0;
    this.low = NaN;
    this.ctx.fillStyle = OFF;
    this.ctx.fillRect(0, 0, W, H);
    this.texture.needsUpdate = true;
  }

  private draw(kmh: number, watts: number | null, profile: RideProfile): void {
    const c = this.ctx;
    c.fillStyle = OFF;
    c.fillRect(0, 0, W, H);
    const text = (s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign): void => {
      c.font = `800 ${size}px "Helvetica Neue", Arial, sans-serif`;
      c.textAlign = align;
      c.fillStyle = color;
      c.fillText(s, x, y);
    };
    c.textBaseline = 'alphabetic';
    const slope = profile.slope;
    text(String(Math.round(Math.abs(kmh))), watts === null ? W / 2 : 64, 66, 78, '#ffffff', 'center');
    text('km/h', watts === null ? W / 2 : 64, 94, 25, '#b4c3d1', 'center');
    if (watts !== null) {
      text(String(Math.round(watts)), 178, 66, 60, '#ffffff', 'center');
      text('W', 178, 94, 25, '#b4c3d1', 'center');
    }
    c.fillStyle = slopeColor(slope);
    c.fillRect(0, 102, W, 44);
    const percent = Math.abs(slope) < 0.0005 ? 0 : slope * 100;
    text(`${percent.toFixed(1).replace('.', ',').replace('-', '−')} %`, W / 2, 138, 41, slope >= 0.03 && slope < 0.09 ? OFF : '#ffffff', 'center');
    this.drawProfile(profile);
    this.texture.needsUpdate = true;
  }

  private drawProfile(p: RideProfile): void {
    const c = this.ctx;
    const pts = p.points;
    if (pts.length < 2) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (const [, y] of pts) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    const span = Math.max(10, (hi - lo) * 1.25);
    const low = (lo + hi - span) / 2;
    if (!(Math.abs(low - this.low) < 60)) {
      this.low = low;
      this.span = span;
    }
    this.low += (low - this.low) * 0.12;
    this.span += (span - this.span) * 0.12;
    const x = (d: number): number => ((d + PROFILE_BEHIND) / (PROFILE_BEHIND + PROFILE_AHEAD)) * W;
    const y = (h: number): number => H - 14 - ((h - this.low) / this.span) * (H - CHART_TOP - 30);
    c.save();
    c.beginPath();
    c.rect(0, CHART_TOP, W, H - CHART_TOP);
    c.clip();
    for (let i = 1; i < pts.length; i++) {
      const [d0, h0] = pts[i - 1];
      const [d1, h1] = pts[i];
      if (d1 - d0 > PROFILE_STEP * 1.5) continue;
      c.globalAlpha = d1 <= 0 ? 0.38 : 1;
      c.fillStyle = slopeColor(p.slopeAt(i));
      c.beginPath();
      c.moveTo(x(d0), H);
      c.lineTo(x(d0), y(h0));
      c.lineTo(x(d1) + 0.7, y(h1));
      c.lineTo(x(d1) + 0.7, H);
      c.fill();
    }
    c.globalAlpha = 1;
    c.beginPath();
    pts.forEach(([d, h], i) => (i === 0 ? c.moveTo(x(d), y(h)) : c.lineTo(x(d), y(h))));
    c.strokeStyle = '#f4f8fb';
    c.lineWidth = 3.5;
    c.lineJoin = 'round';
    c.stroke();
    const rx = x(0);
    const ry = y(p.height);
    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(rx, ry);
    c.lineTo(rx, H);
    c.stroke();
    c.fillStyle = '#ffffff';
    c.strokeStyle = '#0b1016';
    c.lineWidth = 4;
    c.beginPath();
    c.arc(rx, ry, 9, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();
  }
}
