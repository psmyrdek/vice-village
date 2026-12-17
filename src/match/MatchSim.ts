/**
 * The arcade match: 11 v 11 (LKS Zarzecze in a 4-4-2, the visitors in a 4-2-3-1), two halves of exactly 180 s, stepped at a fixed 60 Hz from a seed.
 * No three.js and no DOM, so scripts/check-match.mjs plays whole matches in node.
 *
 * Pitch frame in metres: x along the length (goals at ±46), z across (touchlines at ±28), y up.
 * Team 0 is the player's; the nearest (or receiving) outfield player is picked for them. A player
 * left without input plays on like the others.
 */
import { makeRng, type Rng } from './rng';

export const STEP = 1 / 60;
export const HALF_SECONDS = 180;
const HALF_STEPS = HALF_SECONDS * 60;
export const HALF_L = 46;
export const HALF_W = 28;
const GOAL_HALF = 3.66;
const GOAL_H = 2.44;
const POST_R = 0.12;
const BALL_R = 0.16;
const READY_S = 1.6;
const BREAK_S = 4.5;
const GRAVITY = 9.81;

export type Team = 0 | 1;
export type Phase = 'ready' | 'play' | 'dead' | 'goal' | 'break' | 'full';
export type MatchEvent = 'whistle' | 'half' | 'full' | 'kick' | 'shot' | 'save' | 'post' | 'tackle' | 'goal0' | 'goal1';

export interface MatchInput {
  /** Direction in the pitch frame, length 0..1. */
  x: number;
  z: number;
  sprint: boolean;
}

export interface MatchPlayer {
  readonly team: Team;
  /** 0 is the keeper. */
  readonly n: number;
  x: number;
  z: number;
  /** Position one step ago (the drawing runs between the two). */
  px: number;
  pz: number;
  vx: number;
  vz: number;
  /** Facing, radians: (cos, sin) in (x, z). */
  face: number;
  /** Seconds left of a kick, a lunge, a dive, a stumble. */
  kick: number;
  lunge: number;
  dive: number;
  diveSide: number;
  stun: number;
  cool: number;
  think: number;
  /** The last kick this player has already tried to stop. */
  tried: number;
}

/** Men a side. */
export const SQUAD = 11;
/** Keeper, the back line, the midfield, the men up front. */
type Role = 'gk' | 'def' | 'mid' | 'fwd';
interface Place {
  /** Fractions of half the length and half the width, attacking towards +x. */
  readonly x: number;
  readonly z: number;
  readonly role: Role;
  /** How far up the pitch he may go (fraction of half the length). */
  readonly top: number;
}
const at = (x: number, z: number, role: Role, top = role === 'def' ? 0.35 : 0.86): Place => ({ x, z, role, top });
const BACK_FOUR = [at(-0.6, -0.68, 'def'), at(-0.68, -0.22, 'def', 0.2), at(-0.68, 0.22, 'def', 0.2), at(-0.6, 0.68, 'def')];
/** The home side, 4-4-2: two banks of four and two up front. */
const FOUR_FOUR_TWO: readonly Place[] = [
  at(-0.96, 0, 'gk'), ...BACK_FOUR,
  at(-0.2, -0.7, 'mid'), at(-0.3, -0.22, 'mid', 0.6), at(-0.3, 0.22, 'mid', 0.6), at(-0.2, 0.7, 'mid'),
  at(0.18, -0.18, 'fwd'), at(0.22, 0.16, 'fwd'),
];
/** The visitors, 4-2-3-1: two holding midfielders, three behind the lone striker. */
const FOUR_TWO_THREE_ONE: readonly Place[] = [
  at(-0.96, 0, 'gk'), ...BACK_FOUR,
  at(-0.4, -0.22, 'mid', 0.45), at(-0.4, 0.22, 'mid', 0.45),
  at(-0.04, -0.68, 'mid'), at(-0.06, 0, 'mid'), at(-0.04, 0.68, 'mid'),
  at(0.24, 0, 'fwd'),
];
const FORMATIONS: readonly [readonly Place[], readonly Place[]] = [FOUR_FOUR_TWO, FOUR_TWO_THREE_ONE];
/** Who takes the kick-off (the last man, a striker on both sides). */
const STRIKER = SQUAD - 1;

const RUN = 6.3;
/** Pointed off the pitch, a pass goes there unless a man is within ~45° of the aim. */
const AIM_CONE = 0.7;
/** How near the line the aim must cross for that (m). */
const OUT_REACH = 14;
/** A shot goes for the goal only when the player points within ~35° of it. */
const SHOT_CONE = 0.82;
const SPRINT = 8.3;
/** How good the other side is against someone at the controls (1, and 0.62 to win a challenge: as good as ours). */
const RIVAL = { speed: 0.9, challenge: 0.3, think: 1.55, spread: 1.5, shoot: 0.65 };
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class MatchSim {
  public readonly players: MatchPlayer[] = [];
  public readonly ball = { x: 0, y: BALL_R, z: 0, px: 0, py: BALL_R, pz: 0, vx: 0, vy: 0, vz: 0 };
  public readonly score: [number, number] = [0, 0];
  public readonly shots: [number, number] = [0, 0];
  public phase: Phase = 'ready';
  public half: 1 | 2 = 1;
  /** Steps of the running half. */
  public ticks = 0;
  public owner: MatchPlayer | null = null;
  /** The player's man. */
  public active: MatchPlayer;
  /** Everything that happened since it was last emptied. */
  public readonly events: MatchEvent[] = [];
  /** Both teams play by themselves (tests). */
  public auto = false;
  /** Grip of the ground (1 dry) and whether snow lies on it. */
  public grip = 1;
  public snow = false;

  private readonly rng: Rng;
  private phaseT = 0;
  private lastTouch: Team = 0;
  private kicker: MatchPlayer | null = null;
  private kickerT = 0;
  private kickId = 0;
  private receiver: MatchPlayer | null = null;
  private shotAt: Team | null = null;
  private immune = 0;
  private ownT = 0;
  private idle = 0;
  private restart: { x: number; z: number; taker: MatchPlayer } | null = null;
  private firstKick: Team;
  private kickTeam: Team = 0;
  private buffer: { act: 'pass' | 'shoot'; t: number } | null = null;
  private stillT = 0;
  private stillX = 0;
  private stillZ = 0;
  private scorer: MatchPlayer | null = null;

  constructor(seed: number) {
    this.rng = makeRng(seed);
    for (const team of [0, 1] as const) {
      for (let n = 0; n < SQUAD; n++) {
        this.players.push({
          team, n, x: 0, z: 0, px: 0, pz: 0, vx: 0, vz: 0, face: 0, kick: 0, lunge: 0, dive: 0, diveSide: 1,
          stun: 0, cool: 0, think: this.rng() * 0.3, tried: -1,
        });
      }
    }
    this.active = this.players[STRIKER];
    this.firstKick = this.rng() < 0.5 ? 0 : 1;
    this.lineUp(this.firstKick);
  }

  /** Which way a team attacks; they change ends at half-time. */
  public dir(team: Team): 1 | -1 {
    return (team === 0) === (this.half === 1) ? 1 : -1;
  }

  /** Seconds played in this half. */
  public get clock(): number {
    return this.ticks / 60;
  }

  /** The player's man has the ball. */
  public get hasBall(): boolean {
    return this.owner === this.active;
  }

  public get celebrating(): MatchPlayer | null {
    return this.phase === 'goal' && this.phaseT < 2.2 ? this.scorer : null;
  }

  /** Debug: puts the clock of the running half at `seconds`. */
  public setClock(half: 1 | 2, seconds: number): void {
    if (half !== this.half) {
      this.half = half;
      this.lineUp(half === 1 ? this.firstKick : (1 - this.firstKick) as Team);
    }
    this.ticks = clamp(Math.round(seconds * 60), 0, HALF_STEPS - 1);
  }

  /** E: a pass with the ball, a tackle without it. */
  public passOrTackle(): void {
    if (this.phase !== 'play') return;
    if (this.hasBall) this.pass(this.active, this.aim(this.active));
    else if (this.owner === null && this.receiver === this.active) this.buffer = { act: 'pass', t: 0.45 };
    else this.tackle(this.active);
  }

  public shoot(): void {
    if (this.phase !== 'play') return;
    if (this.hasBall) this.shot(this.active, this.wantX, this.wantZ, true);
    else if (this.owner === null) this.buffer = { act: 'shoot', t: 0.45 };
  }

  private wantX = 0;
  private wantZ = 0;

  public step(input: MatchInput): void {
    const b = this.ball;
    for (const p of this.players) {
      p.px = p.x;
      p.pz = p.z;
    }
    b.px = b.x;
    b.py = b.y;
    b.pz = b.z;
    this.phaseT += STEP;
    if (this.phase === 'full' || this.phase === 'break') {
      // The whistle has gone: they pull up, whoever is in the air lands, the ball rolls out
      this.owner = null;
      this.receiver = null;
      this.restart = null;
      for (const p of this.players) this.movePlayer(p, false, 0);
      this.separate();
      this.moveBall();
      if (this.phase === 'full') return;
    }
    if (this.phase === 'ready') {
      if (this.phaseT < READY_S) return;
      this.phase = 'play';
      this.events.push('whistle');
    }
    if (this.phase === 'break') {
      if (this.phaseT < BREAK_S) return;
      this.half = 2;
      this.ticks = 0;
      this.lineUp((1 - this.firstKick) as Team);
      return;
    }

    this.wantX = this.auto ? 0 : input.x;
    this.wantZ = this.auto ? 0 : input.z;
    const mag = Math.hypot(this.wantX, this.wantZ);
    this.idle = mag > 0.2 ? 0 : this.idle + STEP;

    this.immune -= STEP;
    this.kickerT -= STEP;
    if (this.buffer && (this.buffer.t -= STEP) <= 0) this.buffer = null;
    if (this.owner) this.ownT += STEP;
    this.pickActive();
    // Neither team always gets its challenge in first
    const all = this.players.length;
    for (let i = 0; i < all; i++) this.movePlayer(this.players[this.ticks & 1 ? i : all - 1 - i], input.sprint, mag);
    this.separate();
    this.moveBall();
    if (this.phase === 'play') {
      this.takeBall();
      if (this.buffer && this.hasBall) {
        const act = this.buffer.act;
        this.buffer = null;
        if (act === 'pass') this.pass(this.active, this.aim(this.active));
        else this.shot(this.active, this.wantX, this.wantZ, true);
      }
      this.keepMoving();
    } else if (this.phase === 'dead') this.deadBall();
    else if (this.phase === 'goal' && this.phaseT > 5) {
      this.lineUp(this.kickTeam);
      this.phase = 'play';
      this.events.push('whistle');
    }

    if (++this.ticks >= HALF_STEPS) {
      this.ticks = HALF_STEPS;
      this.phaseT = 0;
      this.phase = this.half === 1 ? 'break' : 'full';
      this.events.push(this.half === 1 ? 'half' : 'full');
    }
  }

  // ------------------------------------------------------------ set pieces

  /** Everyone in their own half, the ball on the spot with `team`. The opening one waits for the whistle. */
  private lineUp(team: Team): void {
    for (const p of this.players) {
      const [x, z] = this.kickOffSpot(p, team);
      p.x = p.px = x;
      p.z = p.pz = z;
      p.vx = p.vz = 0;
      p.face = this.dir(p.team) > 0 ? 0 : Math.PI;
      p.kick = p.lunge = p.dive = p.stun = p.cool = 0;
    }
    const b = this.ball;
    b.x = b.px = b.z = b.pz = b.vx = b.vy = b.vz = 0;
    b.y = b.py = BALL_R;
    this.phase = 'ready';
    this.phaseT = 0;
    this.restart = null;
    this.receiver = null;
    this.shotAt = null;
    this.give(this.players[team * SQUAD + STRIKER], 1.2);
    // Without the kick-off the player starts on a central midfielder
    this.active = team === 0 ? this.players[STRIKER] : this.players[6];
  }

  private kickOffSpot(p: MatchPlayer, team: Team): [number, number] {
    const d = this.dir(p.team);
    if (p.n === STRIKER && p.team === team) return [-0.7 * d, 0];
    const f = this.place(p);
    // The others stay in their own half and out of the centre circle
    const x = Math.min(f.role === 'fwd' ? -0.06 : f.x * 0.9, p.team === team ? -0.04 : -0.22);
    const z = Math.abs(f.z) < 0.25 && x > -0.22 ? Math.sign(f.z || 1) * 0.36 : f.z;
    return [x * HALF_L * d, z * HALF_W * 0.9 * d];
  }

  private place(p: MatchPlayer): Place {
    return FORMATIONS[p.team][p.n];
  }

  private give(p: MatchPlayer, immune = 0.45): void {
    this.owner = p;
    this.ownT = 0;
    this.lastTouch = p.team;
    this.immune = immune;
    this.receiver = null;
    this.shotAt = null;
    p.think = p.n === 0 ? 1.1 : 0.15 + this.rng() * 0.25;
  }

  private out(team: Team, x: number, z: number, taker?: MatchPlayer): void {
    this.phase = 'dead';
    this.phaseT = 0;
    this.owner = null;
    this.receiver = null;
    this.buffer = null;
    const t = taker ?? this.nearest(team, x, z, true);
    this.restart = { x, z, taker: t };
    this.lastTouch = team;
  }

  /** The ball is put on its spot and the taker runs up to it. */
  private deadBall(): void {
    const r = this.restart!;
    const b = this.ball;
    if (this.phaseT > 0.55) {
      b.x = r.x;
      b.z = r.z;
      b.y = BALL_R;
      b.vx = b.vy = b.vz = 0;
    }
    const there = Math.hypot(r.taker.x - r.x, r.taker.z - r.z) < 0.9;
    if ((this.phaseT < 1.1 || !there) && this.phaseT < 3) return;
    if (!there) {
      r.taker.x = r.x;
      r.taker.z = r.z;
    }
    this.phase = 'play';
    this.restart = null;
    r.taker.face = Math.atan2(-Math.sign(r.z) * (Math.abs(r.z) > HALF_W - 1 ? 1 : 0), this.dir(r.taker.team));
    this.give(r.taker, 1.5);
    if (r.taker.n !== 0) r.taker.think = 0.5;
  }

  /** Nobody may sit on the ball for ever. */
  private keepMoving(): void {
    const b = this.ball;
    if (Math.hypot(b.x - this.stillX, b.z - this.stillZ) > 1.5) {
      this.stillX = b.x;
      this.stillZ = b.z;
      this.stillT = 0;
      return;
    }
    this.stillT += STEP;
    if (this.stillT < 6) return;
    this.stillT = 0;
    if (this.owner) this.pass(this.owner, null);
    else this.give(this.nearest(this.lastTouch === 0 ? 1 : 0, b.x, b.z, true), 1);
  }

  // ------------------------------------------------------------ who does what

  private nearest(team: Team, x: number, z: number, outfield: boolean, skip?: MatchPlayer): MatchPlayer {
    let best = this.players[team * SQUAD + 1];
    let bd = Infinity;
    for (let i = team * SQUAD + (outfield ? 1 : 0); i < team * SQUAD + SQUAD; i++) {
      const p = this.players[i];
      if (p === skip) continue;
      const d = Math.hypot(p.x - x, p.z - z) + p.stun * 6;
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  /**
   * Control follows our own ball: to the man who has it, the one a pass is going to, the taker of
   * a set piece. Without the ball it stays where the player left it, until they ask (switchMan).
   */
  private pickActive(): void {
    const o = this.owner;
    const r = this.restart;
    if (this.phase === 'dead' && r && r.taker.team === 0 && r.taker.n > 0) this.active = r.taker;
    else if (o && o.team === 0 && o.n > 0) this.active = o;
    else if (!o && this.receiver && this.receiver.team === 0 && this.receiver.n > 0) this.active = this.receiver;
  }

  /** Q: over to our man nearest the ball; from him, to the next nearest. */
  public switchMan(): void {
    if ((this.phase !== 'play' && this.phase !== 'dead') || this.owner?.team === 0) return;
    const b = this.ball;
    const x = b.x + b.vx * 0.3;
    const z = b.z + b.vz * 0.3;
    const near = this.nearest(0, x, z, true);
    this.active = near === this.active ? this.nearest(0, x, z, true, near) : near;
  }

  /** Someone is playing: the other side goes easier on them than on a team left to itself. */
  private get eased(): boolean {
    return !this.auto && this.idle < 3;
  }

  private aim(p: MatchPlayer): { x: number; z: number } {
    const m = Math.hypot(this.wantX, this.wantZ);
    return m > 0.3 ? { x: this.wantX / m, z: this.wantZ / m } : { x: Math.cos(p.face), z: Math.sin(p.face) };
  }

  // ------------------------------------------------------------ the ball at someone's feet

  private kickBall(p: MatchPlayer, vx: number, vy: number, vz: number): void {
    const b = this.ball;
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    this.owner = null;
    this.lastTouch = p.team;
    this.kicker = p;
    this.kickerT = 0.45;
    this.kickId++;
    p.tried = this.kickId;
    p.kick = 0.32;
    p.face = Math.atan2(vz, vx);
  }

  /** How far the nearest opponent is from the line of a pass, and from its end. */
  private openness(p: MatchPlayer, tx: number, tz: number): number {
    const dx = tx - p.x;
    const dz = tz - p.z;
    const l2 = dx * dx + dz * dz || 1;
    let open = 9;
    for (const o of this.players) {
      if (o.team === p.team) continue;
      const t = clamp(((o.x - p.x) * dx + (o.z - p.z) * dz) / l2, 0.08, 1);
      open = Math.min(open, Math.hypot(o.x - p.x - dx * t, o.z - p.z - dz * t));
    }
    return open;
  }

  /** Best man to pass to: towards `aim` when the player points somewhere, else the most useful one. */
  private findMate(p: MatchPlayer, aim: { x: number; z: number } | null): { mate: MatchPlayer | null; score: number } {
    const out = aim !== null && this.toLine(aim) < OUT_REACH;
    let best: { mate: MatchPlayer | null; score: number } = { mate: aim ? null : this.players[p.team * SQUAD + (p.n === 6 ? 7 : 6)], score: -Infinity };
    for (let i = p.team * SQUAD + (p.n === 0 || aim ? 1 : 0); i < p.team * SQUAD + SQUAD; i++) {
      const m = this.players[i];
      if (m === p || m.stun > 0) continue;
      const dx = m.x - p.x;
      const dz = m.z - p.z;
      const d = Math.hypot(dx, dz) || 1;
      const open = Math.min(this.openness(p, m.x, m.z), 5);
      const along = aim ? (dx * aim.x + dz * aim.z) / d : 0;
      if (aim && out && along < AIM_CONE) continue;
      const score = aim
        ? along * 10 - Math.abs(d - 14) * 0.09 + open * 0.35
        : dx * this.dir(p.team) * 0.14 + open * 1.1 - Math.abs(d - 15) * 0.12 - (m.n === 0 ? 5 : 0);
      if (score > best.score) best = { mate: m, score };
    }
    return best;
  }

  /** Metres from the ball to the touchline or goal line, along `aim`. */
  private toLine(aim: { x: number; z: number }): number {
    const b = this.ball;
    const tx = aim.x > 1e-3 ? (HALF_L - b.x) / aim.x : aim.x < -1e-3 ? (-HALF_L - b.x) / aim.x : Infinity;
    const tz = aim.z > 1e-3 ? (HALF_W - b.z) / aim.z : aim.z < -1e-3 ? (-HALF_W - b.z) / aim.z : Infinity;
    return Math.min(tx, tz);
  }

  private pass(p: MatchPlayer, aim: { x: number; z: number } | null): void {
    const m = this.findMate(p, aim).mate;
    const b = this.ball;
    if (!m) {
      // Pointed out of play with nobody that way: out it goes
      const v = 15 + this.rng() * 2;
      const a = Math.atan2(aim!.z, aim!.x) + (this.rng() - 0.5) * 0.06;
      this.kickBall(p, Math.cos(a) * v, 1.2, Math.sin(a) * v);
      this.receiver = null;
      this.shotAt = null;
      this.events.push('kick');
      return;
    }
    const roll = this.friction();
    const d0 = Math.hypot(m.x - b.x, m.z - b.z);
    const v = clamp(Math.sqrt(70 + 2 * roll * d0) * 1.04, 10, 25);
    // To where he will be, not where he is
    const lead = (d0 / v) * 0.75;
    const tx = clamp(m.x + m.vx * lead, -HALF_L + 1, HALF_L - 1);
    const tz = clamp(m.z + m.vz * lead, -HALF_W + 1, HALF_W - 1);
    const a = Math.atan2(tz - b.z, tx - b.x) + (this.rng() - 0.5) * 0.07;
    this.kickBall(p, Math.cos(a) * v, d0 > 26 ? 3.5 : 0.4, Math.sin(a) * v);
    this.receiver = m;
    this.shotAt = null;
    this.events.push('kick');
  }

  private shot(p: MatchPlayer, wantX: number, wantZ: number, byHand = false): void {
    const b = this.ball;
    const gx = HALF_L * this.dir(p.team);
    const keeper = this.players[(1 - p.team) * SQUAD];
    const dist = Math.hypot(gx - b.x, b.z);
    // The side the player holds, else away from the keeper
    const side = Math.abs(wantZ) > 0.35 && Math.abs(wantZ) > Math.abs(wantX) * 0.4 ? Math.sign(wantZ) : Math.sign(-keeper.z) || (this.rng() < 0.5 ? -1 : 1);
    // A defender at his shoulder spoils it
    const foe = this.nearest((1 - p.team) as Team, p.x, p.z, true);
    const hurried = Math.hypot(foe.x - p.x, foe.z - p.z) < 2.2 ? 1.7 : 1;
    const spread = (this.rng() + this.rng() - 1) * (1.3 + dist * 0.085) * hurried * (p.team === 1 && this.eased ? RIVAL.spread : 1);
    let tz = side * (2.1 + this.rng() * 0.9) + spread;
    const v = 22 + this.rng() * 4;
    if (byHand && Math.hypot(wantX, wantZ) <= 0.3) {
      // Nothing held: the way he faces
      wantX = Math.cos(p.face);
      wantZ = Math.sin(p.face);
    }
    const m = Math.hypot(wantX, wantZ);
    if (byHand) {
      // The player's man kicks it where he is pointed: at the goal only when he points at it
      const toward = ((gx - b.x) * wantX + -b.z * wantZ) / (dist * m || 1);
      if (toward < SHOT_CONE) {
        const a = Math.atan2(wantZ, wantX) + (this.rng() - 0.5) * 0.08;
        this.kickBall(p, Math.cos(a) * v, 2 + this.rng() * 3, Math.sin(a) * v);
        this.receiver = null;
        this.shotAt = null;
        this.events.push('kick');
        return;
      }
      // Where the stick points on the goal line, only half pulled to the corner he leans to
      const line = (gx - b.x) / (wantX || 1e-6);
      tz = (b.z + wantZ * line) * 0.5 + tz * 0.5;
    }
    const t = dist / v;
    const h = 0.3 + this.rng() * 1.5 + Math.max(0, (this.rng() - 0.55) * dist * 0.09);
    const a = Math.atan2(tz - b.z, gx - b.x);
    this.kickBall(p, Math.cos(a) * v, Math.min(h / Math.max(t, 0.35) + 0.5 * GRAVITY * t, 9), Math.sin(a) * v);
    this.receiver = null;
    this.shotAt = (1 - p.team) as Team;
    this.shots[p.team]++;
    this.events.push('shot');
  }

  private tackle(p: MatchPlayer): void {
    if (p.cool > 0 || p.stun > 0) return;
    const b = this.ball;
    p.cool = 0.75;
    p.lunge = 0.3;
    p.face = Math.atan2(b.z - p.z, b.x - p.x);
    this.challenge(p, 2, 0.55);
  }

  private challenge(p: MatchPlayer, reach: number, chance: number): boolean {
    const o = this.owner;
    if (!o || o.team === p.team || o.n === 0 || this.immune > 0) return false;
    if (Math.hypot(o.x - p.x, o.z - p.z) > reach) return false;
    if (this.rng() > chance) {
      p.stun = p === this.active && !this.auto ? 0.5 : 0.45;
      return false;
    }
    o.stun = 0.55;
    this.give(p, 0.6);
    this.events.push('tackle');
    return true;
  }

  // ------------------------------------------------------------ running

  private movePlayer(p: MatchPlayer, sprint: boolean, mag: number): void {
    p.kick = Math.max(0, p.kick - STEP);
    p.lunge = Math.max(0, p.lunge - STEP);
    p.dive = Math.max(0, p.dive - STEP);
    p.stun = Math.max(0, p.stun - STEP);
    p.cool = Math.max(0, p.cool - STEP);
    p.think -= STEP;

    let tx = p.x;
    let tz = p.z;
    let speed = RUN;
    let accel = 26;
    let byHand = false;
    const chased = !this.owner && this.receiver === p;
    if (p === this.active && !this.auto && this.phase === 'play' && mag > 0.2) {
      byHand = true;
      tx = p.x + (this.wantX / mag) * 3;
      tz = p.z + (this.wantZ / mag) * 3;
      speed = (sprint ? SPRINT : RUN) * Math.min(1, mag);
      if (chased) {
        // A pass is on its way to him: he goes to meet it whatever the stick says
        const [ix, iz] = this.meet(p);
        const d = Math.hypot(ix - p.x, iz - p.z) || 1;
        tx = p.x + (this.wantX / mag) * 1.2 + ((ix - p.x) / d) * 1.8;
        tz = p.z + (this.wantZ / mag) * 1.2 + ((iz - p.z) / d) * 1.8;
      }
    } else {
      const go = this.decide(p);
      tx = go[0];
      tz = go[1];
      speed = go[2];
    }
    if (p.team === 1 && this.eased) speed *= RIVAL.speed;
    // Nobody plays as well for the player as they do themselves
    if (p.team === 0 && !byHand && !this.auto) speed *= 0.95;
    if (this.owner === p) speed *= 0.86;
    if (p.stun > 0) speed *= 0.25;
    if (p.lunge > 0) {
      tx = p.x + Math.cos(p.face) * 3;
      tz = p.z + Math.sin(p.face) * 3;
      speed = 9.5;
      accel = 60;
      if (p === this.active && p.lunge < 0.22) this.challenge(p, 1.1, 0.4);
    }
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    const want = d < 0.15 ? 0 : Math.min(speed, d * 5);
    const wx = d > 1e-6 ? (dx / d) * want : 0;
    const wz = d > 1e-6 ? (dz / d) * want : 0;
    const ax = wx - p.vx;
    const az = wz - p.vz;
    const am = Math.hypot(ax, az);
    const k = am > 0 ? Math.min(1, (accel * this.grip * STEP) / am) : 0;
    p.vx += ax * k;
    p.vz += az * k;
    p.x += p.vx * STEP;
    p.z += p.vz * STEP;
    // In front of the goals, off the nets and the fences
    p.x = clamp(p.x, -HALF_L - (Math.abs(p.z) < 4.6 ? -0.25 : 1.6), HALF_L + (Math.abs(p.z) < 4.6 ? -0.25 : 1.6));
    p.z = clamp(p.z, -HALF_W - 1.2, HALF_W + 1.2);

    const sp = Math.hypot(p.vx, p.vz);
    let face = p.face;
    if (p.kick > 0.15 || p.lunge > 0 || p.dive > 0) return;
    if (sp > 0.6 && !(p.n === 0 && sp < 4 && this.owner !== p)) face = Math.atan2(p.vz, p.vx);
    else if (this.owner !== p || !byHand) face = this.owner === p ? p.face : Math.atan2(this.ball.z - p.z, this.ball.x - p.x);
    p.face += wrap(face - p.face) * Math.min(1, STEP * 13);
  }

  /** Where to meet a loose ball. */
  private meet(p: MatchPlayer): [number, number] {
    const b = this.ball;
    const v = Math.hypot(b.vx, b.vz);
    const a = this.friction();
    for (let t = 0; t < 2.6; t += 0.1) {
      const s = Math.max(0, v * t - 0.5 * a * Math.min(t, v / a) ** 2 - (t > v / a ? v * (t - v / a) : 0));
      const x = b.x + (v > 0 ? (b.vx / v) * s : 0);
      const z = b.z + (v > 0 ? (b.vz / v) * s : 0);
      if (Math.hypot(x - p.x, z - p.z) < SPRINT * 0.9 * t + 0.5) return [clamp(x, -HALF_L, HALF_L), clamp(z, -HALF_W, HALF_W)];
    }
    return [clamp(b.x + b.vx, -HALF_L, HALF_L), clamp(b.z + b.vz, -HALF_W, HALF_W)];
  }

  /** The place in the formation, which moves up, back and across with the ball. */
  private station(p: MatchPlayer): [number, number] {
    const d = this.dir(p.team);
    const b = this.ball;
    const mine = (this.owner?.team ?? this.lastTouch) === p.team;
    const f = this.place(p);
    const push = (b.x * d) / HALF_L;
    let x = f.x + push * 0.62 + (mine ? 0.13 : -0.07);
    let z = f.z * (mine ? 1 : 0.72) + (b.z / HALF_W) * 0.28 * d;
    if (f.role === 'fwd') {
      // Up front they stay on the last line, apart from each other
      x = Math.max(x, push + (mine ? 0.2 : 0));
      z = f.z * 1.4 + (b.z / HALF_W) * 0.16 * d;
    }
    x = clamp(x, -0.86, f.top);
    return [x * HALF_L * d, clamp(z, -0.9, 0.9) * HALF_W * d];
  }

  /** Target and speed of a player nobody is steering. */
  private decide(p: MatchPlayer): [number, number, number] {
    const b = this.ball;
    const o = this.owner;
    const d = this.dir(p.team);
    if (this.phase === 'break' || this.phase === 'full') return [p.x, p.z, 0];
    if (this.phase === 'goal') {
      if (this.phaseT < 2.2) {
        if (p === this.scorer) return [p.x + d, p.z + Math.sign(p.z || 1) * 2, 4.5];
        if (this.scorer && p.team === this.scorer.team && p.n > 0) return [this.scorer.x - d * 1.5, this.scorer.z, 5.5];
        return [p.x, p.z, 0];
      }
      const [x, z] = this.kickOffSpot(p, this.kickTeam);
      return [x, z, 10];
    }
    if (this.phase === 'dead') {
      const r = this.restart!;
      if (p === r.taker) return [r.x, r.z, 11];
      const [sx, sz] = p.n === 0 ? this.keeperSpot(p) : this.station(p);
      const away = Math.hypot(sx - r.x, sz - r.z);
      // The other side gives the taker room
      if (p.team !== r.taker.team && away < 7) {
        const k = 7 / (away || 1);
        return [r.x + (away ? sx - r.x : -d) * k, r.z + (sz - r.z) * k, RUN];
      }
      return [sx, sz, RUN];
    }
    if (p.n === 0) return this.keeper(p);
    if (o === p) return this.carry(p);
    if (!o) {
      if (this.receiver === p) return [...this.meet(p), SPRINT];
      // The nearest of each side goes for it
      if (this.receiver?.team !== p.team && this.nearest(p.team, b.x + b.vx * 0.4, b.z + b.vz * 0.4, true) === p) return [...this.meet(p), SPRINT];
      return [...this.station(p), RUN];
    }
    if (o.team === p.team) {
      const [x, z] = this.station(p);
      return [x, z, Math.hypot(x - p.x, z - p.z) > 9 ? SPRINT : RUN];
    }
    // Defending: one presses the ball, one covers behind him, the rest hold their places
    // (when the player's man is the nearest and not on him yet, a mate presses as well)
    const a = this.active;
    const late = p.team === 0 && !this.auto && Math.hypot(a.x - o.x, a.z - o.z) > 1.8;
    const first = this.nearest(p.team, o.x, o.z, true, late ? a : undefined);
    const dist = Math.hypot(o.x - p.x, o.z - p.z);
    // Whoever is close enough goes in, not only the one pressing
    if (dist < 1.45 && o.n !== 0 && p.cool <= 0 && this.immune <= 0 && p.stun <= 0) {
      p.cool = 0.8 + this.rng() * 0.6;
      p.kick = 0.2;
      this.challenge(p, 1.6, p.team === 1 ? (this.eased ? RIVAL.challenge : 0.62) : this.auto ? 0.62 : 0.45);
    }
    if (p === first && o.n !== 0) {
      const lead = Math.min(0.5, dist * 0.06);
      return [o.x + o.vx * lead - d * 0.6, o.z + o.vz * lead, dist > 4 ? SPRINT * 0.97 : RUN];
    }
    if (p === this.nearest(p.team, o.x - d * 6, o.z * 0.8, true, first)) return [o.x - d * 5, o.z * 0.85, SPRINT * 0.9];
    const [x, z] = this.station(p);
    return [x, z, RUN];
  }

  /** A computer player with the ball: shoot, pass or run at the goal. */
  private carry(p: MatchPlayer): [number, number, number] {
    const d = this.dir(p.team);
    const toGoal = Math.hypot(HALF_L * d - p.x, p.z);
    const foe = this.nearest((1 - p.team) as Team, p.x, p.z, true);
    const press = Math.hypot(foe.x - p.x, foe.z - p.z);
    // The player's own man waits for them a moment before he plays on by himself
    const waits = p === this.active && !this.auto;
    if (waits && this.idle < 3) return [p.x, p.z, 0];
    if (p.think <= 0) {
      p.think = (0.22 + this.rng() * 0.2) * (p.team === 1 && this.eased ? RIVAL.think : 1);
      const wide = Math.abs(p.z) / (Math.abs(HALF_L * d - p.x) + 1);
      const clear = this.openness(p, p.x + (HALF_L * d - p.x) * 0.3, p.z * 0.7) > 0.9;
      const chance = toGoal < 27 && wide < 1.5 ? clamp(1.05 - toGoal / 27, 0.04, 0.8) * (clear ? 1 : 0.35) * (p.team === 1 && this.eased ? RIVAL.shoot : 1) : 0;
      if (this.rng() < chance) {
        this.shot(p, 0, 0);
        return [p.x, p.z, 0];
      }
      const mate = this.findMate(p, null);
      const urge = press < 3.5 ? 0.6 : 0.12;
      if (mate.score > 1.5 && this.rng() < urge + (mate.score > 5 ? 0.12 : 0)) {
        this.pass(p, null);
        return [p.x, p.z, 0];
      }
    }
    // At the goal, round whoever is in the way
    let hx = HALF_L * d - p.x;
    let hz = p.z * (toGoal < 24 ? -0.9 : -0.35);
    const hl = Math.hypot(hx, hz) || 1;
    hx /= hl;
    hz /= hl;
    if (press < 5 && (foe.x - p.x) * hx + (foe.z - p.z) * hz > 0) {
      const side = Math.sign((foe.z - p.z) * hx - (foe.x - p.x) * hz) || 1;
      const k = (5 - press) / 5;
      hx += hz * side * k * 1.3;
      hz -= hx * side * k * 1.3;
    }
    if (Math.abs(p.z) > HALF_W - 3) hz -= Math.sign(p.z) * 0.8;
    const l = Math.hypot(hx, hz) || 1;
    return [p.x + (hx / l) * 4, p.z + (hz / l) * 4, press > 4 ? SPRINT * 0.95 : RUN];
  }

  private keeperSpot(p: MatchPlayer): [number, number] {
    const d = this.dir(p.team);
    const gx = -HALF_L * d;
    const b = this.ball;
    const dist = Math.hypot(b.x - gx, b.z) || 1;
    // On the line from the ball to the goal, further out when the ball is closer
    const out = clamp(5.5 - dist * 0.05, 1, 4.5);
    return [gx + ((b.x - gx) / dist) * out, (b.z / dist) * out];
  }

  private keeper(p: MatchPlayer): [number, number, number] {
    const d = this.dir(p.team);
    const gx = -HALF_L * d;
    const b = this.ball;
    if (this.owner === p) {
      if (p.think <= 0) this.pass(p, null);
      return [gx + d * 5, clamp(p.z, -6, 6), 2.5];
    }
    const towards = -b.vx * d;
    if (!this.owner && towards > 5) {
      const t = (b.x - p.x) * d > 0 ? ((b.x - p.x) * d) / towards : 0;
      const z = b.z + b.vz * t;
      if (t < 1.4 && Math.abs(z) < GOAL_HALF + 2.5) {
        if (this.shotAt === p.team && t < 0.42 && Math.abs(z - p.z) > 0.7 && p.dive <= 0) {
          p.dive = 0.75;
          p.diveSide = Math.sign(z - p.z);
        }
        return [p.x, z, p.dive > 0 ? 6.2 : 4.2];
      }
    }
    // Off his line for a loose ball in the box
    if (!this.owner && Math.abs(b.x - gx) < 15 && Math.abs(b.z) < 18 && Math.hypot(b.vx, b.vz) < 14) {
      const foe = this.nearest((1 - p.team) as Team, b.x, b.z, true);
      if (Math.hypot(p.x - b.x, p.z - b.z) < Math.hypot(foe.x - b.x, foe.z - b.z) + 1) return [...this.meet(p), SPRINT];
    }
    return [...this.keeperSpot(p), 5];
  }

  /** Two bodies never share a spot. */
  private separate(): void {
    const ps = this.players;
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const dx = ps[j].x - ps[i].x;
        const dz = ps[j].z - ps[i].z;
        const d = Math.hypot(dx, dz);
        if (d >= 0.75) continue;
        const k = ((0.75 - d) * 0.5) / (d || 1);
        const ux = d ? dx : 0.01;
        ps[i].x -= ux * k;
        ps[i].z -= dz * k;
        ps[j].x += ux * k;
        ps[j].z += dz * k;
      }
    }
  }

  // ------------------------------------------------------------ the ball

  /** A wet pitch is quick, a snowy one slow (m/s² while it rolls). */
  private friction(): number {
    return this.snow ? 5.2 : 3.9 - (1 - this.grip) * 4;
  }

  private moveBall(): void {
    const b = this.ball;
    const o = this.owner;
    if (o) {
      // At the feet, in the keeper's hands
      const held = o.n === 0;
      const reach = held ? 0.38 : 0.62 + Math.min(0.25, Math.hypot(o.vx, o.vz) * 0.03);
      const k = Math.min(1, STEP * 18);
      b.x += (o.x + Math.cos(o.face) * reach - b.x) * k + o.vx * STEP * (1 - k);
      b.z += (o.z + Math.sin(o.face) * reach - b.z) * k + o.vz * STEP * (1 - k);
      b.y += ((held ? 1.05 : BALL_R) - b.y) * k;
      b.vx = o.vx;
      b.vz = o.vz;
      b.vy = 0;
      // Carried over the line it is out like any other
      if (this.phase === 'play' && !held) this.checkLines();
      return;
    }
    b.x += b.vx * STEP;
    b.y += b.vy * STEP;
    b.z += b.vz * STEP;
    if (b.y > BALL_R + 0.01 || b.vy > 0.8) {
      b.vy -= GRAVITY * STEP;
      if (b.y < BALL_R) {
        b.y = BALL_R;
        b.vy = b.vy < -1.4 ? -b.vy * (this.snow ? 0.2 : 0.5) : 0;
        b.vx *= 0.9;
        b.vz *= 0.9;
      }
    } else {
      b.y = BALL_R;
      b.vy = 0;
      const v = Math.hypot(b.vx, b.vz);
      const k = v > 0 ? Math.max(0, 1 - (this.friction() * STEP) / v) : 0;
      b.vx *= k;
      b.vz *= k;
    }
    if (this.phase === 'play') this.checkLines();
    if (this.phase === 'goal' && Math.abs(b.x) > HALF_L) {
      // In the net
      const s = Math.sign(b.x);
      if (b.x * s > HALF_L + 1.85) {
        b.x = s * (HALF_L + 1.85);
        b.vx *= -0.12;
        b.vz *= 0.3;
      }
      if (Math.abs(b.z) > GOAL_HALF - BALL_R) {
        b.z = Math.sign(b.z) * (GOAL_HALF - BALL_R);
        b.vz *= -0.2;
      }
    } else if (Math.abs(b.x) > HALF_L + 3) {
      // The fences behind the goals
      b.x = Math.sign(b.x) * (HALF_L + 3);
      b.vx *= -0.25;
    }
    if (Math.abs(b.z) > HALF_W + 3) {
      b.z = Math.sign(b.z) * (HALF_W + 3);
      b.vz *= -0.2;
    }
  }

  private checkLines(): void {
    const b = this.ball;
    const side = b.x > 0 ? 1 : -1;
    if (b.x * side > HALF_L) {
      const az = Math.abs(b.z);
      if (b.px * side <= HALF_L && !this.owner) {
        // Woodwork
        const post = Math.abs(az - GOAL_HALF) < POST_R + BALL_R && b.y < GOAL_H + BALL_R;
        const bar = az < GOAL_HALF && Math.abs(b.y - GOAL_H) < POST_R + BALL_R;
        if (post || bar) {
          b.x = side * HALF_L - side * 0.02;
          b.vx *= -0.55;
          if (post) b.vz += Math.sign(az - GOAL_HALF) * Math.sign(b.z) * 3;
          else b.vy = b.y > GOAL_H ? 3 : -2;
          this.kickId++;
          this.shotAt = null;
          this.events.push('post');
          return;
        }
      }
      const defender: Team = this.dir(0) === side ? 1 : 0;
      if (az < GOAL_HALF && b.y < GOAL_H) {
        this.goal((1 - defender) as Team);
        return;
      }
      if (this.lastTouch === defender) this.out((1 - defender) as Team, side * (HALF_L - 0.3), Math.sign(b.z || 1) * (HALF_W - 0.3));
      else this.out(defender, side * (HALF_L - 5), Math.sign(b.z || 1) * 4, this.players[defender * SQUAD]);
      return;
    }
    if (Math.abs(b.z) > HALF_W) this.out((1 - this.lastTouch) as Team, clamp(b.x, -HALF_L + 1, HALF_L - 1), Math.sign(b.z) * HALF_W);
  }

  private goal(team: Team): void {
    this.score[team]++;
    this.phase = 'goal';
    this.phaseT = 0;
    this.owner = null;
    this.receiver = null;
    this.shotAt = null;
    this.buffer = null;
    this.kickTeam = (1 - team) as Team;
    this.scorer = this.kicker && this.kicker.team === team ? this.kicker : this.nearest(team, this.ball.x, this.ball.z, true);
    this.events.push(team === 0 ? 'goal0' : 'goal1', 'whistle');
  }

  /** Someone gets to a loose ball: a pass received, cut out, or a shot saved. */
  private takeBall(): void {
    if (this.owner) return;
    const b = this.ball;
    const v = Math.hypot(b.vx, b.vz);
    let best: MatchPlayer | null = null;
    let bd = Infinity;
    for (const p of this.players) {
      if (p.stun > 0 || (p === this.kicker && this.kickerT > 0)) continue;
      const keeper = p.n === 0;
      const reach = keeper ? (p.dive > 0 ? 1.5 : 1.15) : 0.95;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d > reach || b.y > (keeper ? 2.35 : 1.5) || d >= bd) continue;
      if (p.tried === this.kickId && v > 6) continue;
      bd = d;
      best = p;
    }
    if (!best) return;
    best.tried = this.kickId;
    if (best.n === 0) {
      if (v < 13) {
        this.give(best, 9);
        return;
      }
      const roll = this.rng();
      const hold = clamp(1 - (v - 13) * 0.021 - bd * 0.14, 0.2, 0.95);
      if (roll > hold) return; // through him
      this.events.push('save');
      if (roll < hold * 0.6) this.give(best, 9);
      else this.deflect(best, 0.3);
      return;
    }
    const mate = best.team === this.lastTouch;
    const chance = best === this.receiver ? 1 : mate ? clamp(1.5 - v / 22, 0, 1) : clamp(1.15 - v / 22, 0.15, 1);
    if (this.rng() < chance) this.give(best, 0.35);
    else if (!mate && v > 15 && this.rng() < 0.5) this.deflect(best, 0.35);
  }

  private deflect(p: MatchPlayer, keep: number): void {
    const b = this.ball;
    const v = Math.hypot(b.vx, b.vz) * keep;
    const a = Math.atan2(-b.vz, -b.vx) + (this.rng() - 0.5) * 2.6;
    b.vx = Math.cos(a) * v;
    b.vz = Math.sin(a) * v;
    b.vy = 1.5;
    this.lastTouch = p.team;
    this.kicker = p;
    this.kickerT = 0.25;
    this.kickId++;
    this.receiver = null;
    this.shotAt = null;
  }
}
