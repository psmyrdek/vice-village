import * as THREE from 'three';

/**
 * Poland v France from Euro 2024 in very few pixels, on a canvas texture: two teams of eleven, a
 * ball that is passed, shot and saved, a camera that follows it, the score and the clock. The
 * play is simulated, the goals are the real ones: two penalties, 1:1. It is played only while
 * someone is near enough to see it, a few frames a second like any cheap screen.
 */
const W = 128;
const H = 72;
/** The pitch in screen pixels; the camera pans along it. */
const PW = 210;
const PH = 56;
const TOP = 13;
const FPS = 10;
const RANGE = 170;
/** Match minutes per real second: 90 minutes in six. */
const PACE = 0.25;

/** Shirts, shorts and the colour of the name on the scoreboard. */
const KIT = [
  { name: 'POL', shirt: '#f4f4f4', shorts: '#d3282f', label: '#f4f4f4' },
  { name: 'FRA', shirt: '#2547b8', shorts: '#f4f4f4', label: '#8fb0ff' },
] as const;
/** Goals of 25 June 2024, by full minutes played: 56' France, 79' Poland, both from the spot. */
const PENALTIES: ReadonlyArray<{ minute: number; team: 0 | 1 }> = [
  { minute: 55, team: 1 },
  { minute: 78, team: 0 },
];
/** The screen is first seen with the second half starting (it was 0:0 at half-time). */
const FIRST_MINUTE = 45;
const SPOT = 19;
/** 3 x 5 pixel glyphs, a row per three bits. */
const GLYPH: Record<string, number> = {
  '0': 0b111101101101111, '1': 0b010110010010111, '2': 0b111001111100111, '3': 0b111001111001111, '4': 0b101101111001001,
  '5': 0b111100111001111, '6': 0b111100111101111, '7': 0b111001001001001, '8': 0b111101111101111, '9': 0b111101111001111,
  ':': 0b000010000010000, "'": 0b010010000000000, '!': 0b010010010000010,
  P: 0b111101111100100, F: 0b111100111100100, U: 0b101101101101111, A: 0b111101111101101, R: 0b110101110101101, E: 0b111100111100111,
  G: 0b111100101101111, O: 0b111101101101111, L: 0b100100100100111,
};
/** 4-4-2 as fractions of the pitch, attacking towards +x. */
const FORMATION: ReadonlyArray<readonly [number, number]> = [
  [0.03, 0.5], [0.2, 0.15], [0.17, 0.38], [0.17, 0.62], [0.2, 0.85],
  [0.42, 0.12], [0.38, 0.38], [0.38, 0.62], [0.42, 0.88], [0.6, 0.36], [0.6, 0.64],
];

interface Player {
  team: 0 | 1;
  n: number;
  x: number;
  y: number;
}

export class MatchScreen {
  public readonly texture: THREE.CanvasTexture;
  /** A goal has just been scored on the screen. */
  public onGoal?: () => void;
  public readonly score: [number, number] = [0, 0];
  private readonly ctx: CanvasRenderingContext2D;
  private readonly players: Player[] = [];
  private ball = { x: PW / 2, y: PH / 2, vx: 0, vy: 0 };
  private holder: Player | null = null;
  private target: Player | null = null;
  private shot = false;
  private hold = 1;
  private minute = FIRST_MINUTE;
  /** A penalty being taken: seconds to the kick (then until the ball is in). */
  private penalty: { team: 0 | 1; t: number } | null = null;
  private pause = 0;
  private camera = PW / 2;
  private carry = 0;
  private lit = true;

  constructor(private readonly x: number, private readonly y: number, private readonly z: number) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    this.ctx = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    for (const team of [0, 1] as const) for (let n = 0; n < 11; n++) this.players.push({ team, n, x: 0, y: 0 });
    this.kickOff(0);
    this.draw();
  }

  public update(dt: number, viewer: THREE.Vector3, on: boolean): void {
    if (!on) {
      if (!this.lit) return;
      this.lit = false;
      this.ctx.fillStyle = '#07090b';
      this.ctx.fillRect(0, 0, W, H);
      this.texture.needsUpdate = true;
      return;
    }
    if (Math.hypot(viewer.x - this.x, viewer.y - this.y, viewer.z - this.z) > RANGE && this.lit) return;
    this.lit = true;
    this.carry = Math.min(0.5, this.carry + dt);
    if (this.carry < 1 / FPS) return;
    while (this.carry >= 1 / FPS) {
      this.carry -= 1 / FPS;
      this.step(1 / FPS);
    }
    this.draw();
  }

  private home(p: Player): [number, number] {
    const [fx, fy] = FORMATION[p.n];
    // The whole team moves up and back with the ball
    const push = p.n === 0 ? 0 : (this.ball.x / PW - 0.5) * 0.42;
    const x = p.team === 0 ? fx + push : 1 - fx + push;
    return [THREE.MathUtils.clamp(x, 0.02, 0.98) * PW, (p.n === 0 ? fy : fy * 0.8 + 0.2 * (this.ball.y / PH)) * PH];
  }

  private kickOff(team: 0 | 1): void {
    this.ball = { x: PW / 2, y: PH / 2, vx: 0, vy: 0 };
    for (const p of this.players) {
      const [x, y] = this.home(p);
      p.x = p.team === 0 ? Math.min(x, PW / 2 - 4) : Math.max(x, PW / 2 + 4);
      p.y = y;
    }
    this.holder = this.players[team * 11 + 9];
    this.target = null;
    this.shot = false;
    this.hold = 1.2;
  }

  private step(dt: number): void {
    if (this.pause > 0) {
      this.pause -= dt;
      if (this.pause <= 0) {
        if (this.minute >= 90) {
          this.minute = 0;
          this.score[0] = this.score[1] = 0;
        }
        this.kickOff(this.ball.x < PW / 2 ? 0 : 1);
      }
      return;
    }
    // The clock on the board stands still for a penalty
    if (this.penalty) {
      this.takePenalty(this.penalty, dt);
      return;
    }
    const before = this.minute;
    this.minute += PACE * dt;
    const b = this.ball;
    const due = PENALTIES.find((p) => before < p.minute && this.minute >= p.minute);
    if (due) {
      this.penalty = { team: due.team, t: 4.5 };
      this.holder = this.target = null;
      this.shot = false;
    }

    // Everyone keeps their place; the nearest of the other side goes for the ball
    let chaser: Player | null = null;
    let best = Infinity;
    for (const p of this.players) {
      if (p === this.holder || (this.holder && p.team === this.holder.team) || p.n === 0) continue;
      const d = Math.hypot(p.x - b.x, p.y - b.y);
      if (d < best) [best, chaser] = [d, p];
    }
    for (const p of this.players) {
      let [tx, ty] = this.home(p);
      let v = 9;
      if (p === this.holder) {
        tx = p.team === 0 ? PW - 8 : 8;
        ty = PH / 2;
        v = p.n === 0 ? 0 : 11;
      } else if (p === chaser || p === this.target) {
        [tx, ty, v] = [b.x, b.y, 12.5];
      } else if (p.n === 0) {
        ty = THREE.MathUtils.clamp(b.y, PH / 2 - 6, PH / 2 + 6);
        v = 6;
      }
      const d = Math.hypot(tx - p.x, ty - p.y);
      if (d > 0.5) {
        p.x += ((tx - p.x) / d) * Math.min(d, v * dt);
        p.y += ((ty - p.y) / d) * Math.min(d, v * dt);
      }
    }

    if (this.holder) {
      const h = this.holder;
      const dir = h.team === 0 ? 1 : -1;
      b.x = h.x + dir * 2;
      b.y = h.y + 0.5;
      this.hold -= dt;
      if (chaser && best < 2.2 && Math.random() < dt * 1.1) {
        this.holder = chaser;
        this.hold = 0.6 + Math.random();
      } else if (this.hold <= 0) this.play(h, dir);
      return;
    }

    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (this.shot && (b.x < 1 || b.x > PW - 1)) {
      const right = b.x > PW / 2;
      const keeper = this.players[right ? 11 : 0];
      // Saved or wide: the only goals of this match are the two penalties
      if (Math.abs(b.y - PH / 2) < 7) keeper.y = b.y;
      this.holder = keeper;
      this.hold = 1.4;
      this.shot = false;
      return;
    }
    if (b.y < 1 || b.y > PH - 1 || b.x < 1 || b.x > PW - 1) {
      // Out: the side that did not touch it last takes it from there
      b.x = THREE.MathUtils.clamp(b.x, 2, PW - 2);
      b.y = THREE.MathUtils.clamp(b.y, 2, PH - 2);
      this.take(1.2);
      return;
    }
    if (!this.shot) {
      for (const p of this.players) {
        if (Math.hypot(p.x - b.x, p.y - b.y) > 2 || (p !== this.target && Math.random() > dt * 4)) continue;
        this.holder = p;
        this.target = null;
        this.hold = 0.5 + Math.random() * 1.6;
        return;
      }
      b.vx *= 1 - dt * 0.5;
      b.vy *= 1 - dt * 0.5;
      if (Math.hypot(b.vx, b.vy) < 5) this.take(0.5);
    }
    if (this.minute >= 90) this.pause = 8;
  }

  /** Everyone out of the box, the taker on the spot, the keeper the wrong way. */
  private takePenalty(p: { team: 0 | 1; t: number }, dt: number): void {
    const dir = p.team === 0 ? 1 : -1;
    const line = p.team === 0 ? PW : 0;
    const taker = this.players[p.team * 11 + 9];
    const keeper = this.players[(1 - p.team) * 11];
    const b = this.ball;
    p.t -= dt;
    const kicked = p.t <= 0;
    this.players.forEach((q, i) => {
      let tx = line - dir * (34 + (i % 4) * 4);
      let ty = 8 + ((i * 17) % 41);
      if (q === taker) [tx, ty] = [line - dir * (kicked ? SPOT : SPOT + 5), PH / 2];
      else if (q === keeper) [tx, ty] = [line - dir, PH / 2 + (kicked ? 5 : 0)];
      else if (q.n === 0) [tx, ty] = this.home(q);
      const d = Math.hypot(tx - q.x, ty - q.y);
      const v = Math.min(d, 20 * dt);
      if (d > 0.2) {
        q.x += ((tx - q.x) / d) * v;
        q.y += ((ty - q.y) / d) * v;
      }
    });
    if (!kicked) {
      b.x = line - dir * SPOT;
      b.y = PH / 2;
      return;
    }
    b.x += dir * 48 * dt;
    b.y -= 11 * dt;
    if ((b.x - line) * dir >= 0) {
      this.penalty = null;
      this.goal(p.team);
    }
  }

  /** A goal for this side (also the debug API's matchGoal()). */
  public goal(team: 0 | 1): void {
    this.score[team]++;
    this.ball.x = team === 0 ? PW : 0;
    this.holder = this.penalty = null;
    this.pause = 3.5;
    this.onGoal?.();
  }

  /** The player nearest the ball has it. */
  private take(hold: number): void {
    const b = this.ball;
    this.holder = this.players.reduce((a, p) => (Math.hypot(p.x - b.x, p.y - b.y) < Math.hypot(a.x - b.x, a.y - b.y) ? p : a));
    this.target = null;
    this.hold = hold;
  }

  /** Shoot when near the goal, otherwise pass, mostly forwards. */
  private play(h: Player, dir: number): void {
    const goal = dir > 0 ? PW : 0;
    const b = this.ball;
    this.holder = null;
    if (Math.abs(goal - h.x) < 62 && Math.random() < 0.7) {
      const ty = PH / 2 + (Math.random() - 0.5) * 18;
      const d = Math.hypot(goal - b.x, ty - b.y) || 1;
      b.vx = ((goal - b.x) / d) * 62;
      b.vy = ((ty - b.y) / d) * 62;
      this.shot = true;
      return;
    }
    let mate = h;
    let value = -Infinity;
    for (const p of this.players) {
      if (p === h || p.team !== h.team || p.n === 0) continue;
      const v = (p.x - h.x) * dir * 0.5 - Math.hypot(p.x - h.x, p.y - h.y) * 0.5 + Math.random() * 34;
      if (v > value) [value, mate] = [v, p];
    }
    const d = Math.hypot(mate.x - b.x, mate.y - b.y) || 1;
    const v = 24 + d * 0.45;
    b.vx = ((mate.x - b.x) / d) * v;
    b.vy = ((mate.y - b.y) / d) * v;
    this.target = mate;
  }

  private text(s: string, x: number, y: number, color: string, k = 1): void {
    this.ctx.fillStyle = color;
    for (const ch of s) {
      const g = GLYPH[ch];
      if (g !== undefined) for (let i = 0; i < 15; i++) if (g & (1 << (14 - i))) this.ctx.fillRect(x + (i % 3) * k, y + Math.floor(i / 3) * k, k, k);
      x += 4 * k;
    }
  }

  private draw(): void {
    const c = this.ctx;
    this.camera += (THREE.MathUtils.clamp(this.ball.x, W / 2 - 6, PW - W / 2 + 6) - this.camera) * 0.16;
    const ox = Math.round(W / 2 - this.camera);
    // The stand, then mown stripes
    c.fillStyle = '#23313f';
    c.fillRect(0, 0, W, TOP);
    for (let i = 0; i < 60; i++) {
      c.fillStyle = ['#8a94a0', '#b5463f', '#d9d6c8', '#46566a'][i % 4];
      c.fillRect((((i * 37 + ox) % W) + W) % W, 8 + ((i * 7) % 4), 1, 1);
    }
    for (let i = -1; i < 12; i++) {
      c.fillStyle = i % 2 ? '#2f8f3a' : '#38a045';
      c.fillRect(ox + i * 20, TOP, 20, H - TOP);
    }
    // Lines and goals
    c.fillStyle = '#d7f0d4';
    c.fillRect(ox, TOP + 1, PW, 1);
    c.fillRect(ox, TOP + PH, PW, 1);
    for (const x of [0, PW / 2, PW]) c.fillRect(ox + x, TOP + 1, 1, PH);
    for (const [x, s] of [[0, 1], [PW, -1]] as const) {
      c.fillRect(ox + x + s * 28, TOP + 13, 1, 31);
      c.fillRect(ox + Math.min(x, x + s * 28), TOP + 13, 28, 1);
      c.fillRect(ox + Math.min(x, x + s * 28), TOP + 43, 28, 1);
      c.fillRect(ox + (s > 0 ? -3 : PW + 1), TOP + PH / 2 - 7, 3, 14);
    }
    for (let a = 0; a < 24; a++) c.fillRect(ox + PW / 2 + Math.round(Math.cos(a / 3.82) * 11), TOP + PH / 2 + Math.round(Math.sin(a / 3.82) * 9), 1, 1);
    for (const p of this.players) {
      const x = ox + Math.round(p.x);
      const y = TOP + Math.round(p.y);
      c.fillStyle = '#1f6a2a';
      c.fillRect(x - 1, y + 1, 3, 1);
      c.fillStyle = p.n === 0 ? '#f2c230' : KIT[p.team].shirt;
      c.fillRect(x - 1, y - 2, 2, 2);
      c.fillStyle = KIT[p.team].shorts;
      c.fillRect(x - 1, y, 2, 1);
      c.fillStyle = '#e0ac84';
      c.fillRect(x - 1, y - 3, 2, 1);
    }
    c.fillStyle = '#ffffff';
    c.fillRect(ox + Math.round(this.ball.x), TOP + Math.round(this.ball.y), 2, 2);
    // Score and clock
    c.fillStyle = '#0c1420';
    c.fillRect(2, 2, 69, 9);
    this.text(KIT[0].name, 4, 4, KIT[0].label);
    this.text(`${this.score[0]}:${this.score[1]}`, 18, 4, '#ffd84a');
    this.text(KIT[1].name, 34, 4, KIT[1].label);
    this.text(`${Math.min(90, Math.floor(this.minute) + 1)}'`, 54, 4, '#ffffff');
    this.text('EURO', W - 18, 2, '#ffffff');
    if (this.pause > 0 && this.minute < 90 && Math.floor(this.pause * 4) % 2 === 0) this.text('GOL!', W / 2 - 24, 30, '#ffd84a', 3);
    this.texture.needsUpdate = true;
  }
}
