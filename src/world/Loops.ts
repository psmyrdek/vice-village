import { DISCOVERIES, type Discovery } from './Discoveries';
import { progress } from '../save/ProgressStore';

const lower: Discovery = { id: 'sola', name: 'Żywiecka nad Sołą', x: 2711.1, z: -4437.7, radius: 34, access: 'land' };
const places = [...DISCOVERIES, lower];
function loop(name: string, a: string, b: string, c: string) {
  const stops = [a,b,c,a].map(id => places.find(p => p.id === id)!);
  return { name, id: [a,b,c].join('-'), stops };
}
export const LOOPS = [
  loop('Po lekcjach', 'szkola', 'osp', 'kaplica'),
  loop('Sąsiedzi', 'szalas', 'kosciol', 'halny'),
  loop('Ostatni pociąg', 'stacja', 'boisko', 'osp'),
  loop('Na fali', 'halny', 'jezioro', 'oczkow'),
  loop('Trzy brzegi', 'zadziele', 'halny', 'oczkow'),
  loop('Dwa jeziora', 'tresna', 'zapora', 'sola'),
  loop('Korona Beskidów', 'zapora', 'sola', 'przegibek'),
  loop('Wielka pętla', 'most', 'tresna', 'stacja'),
];
export type Loop = typeof LOOPS[number];

// First contact starts the clock. Each subsequent contact advances exactly one stop.
// A change of transport is legal, a jump is not. No award for a submerged vehicle.
export class LoopRace {
  route: Loop | null = null;
  index = 0;
  time = 0;
  record = false;
  get target() { return this.route?.stops[this.index]; }
  get active() { return !!this.target; }
  start(route: Loop | null) {
    this.route = route;
    this.index = this.time = 0;
    this.record = false;
  }
  update(dt: number, x: number, z: number, drowned: boolean) {
    const p = this.target;
    if (!p) return false;
    if (this.index) this.time += dt;
    if (drowned || (x-p.x)**2 + (z-p.z)**2 > p.radius**2) return false;
    this.index++;
    if (!this.target) {
      const key = this.route!.id;
      const t = Math.max(0.1, Math.round(this.time * 10) / 10);
      this.record = t < (progress.doc.loops[key] ?? Infinity);
      if (this.record) {
        progress.doc.loops[key] = t;
        progress.markDirty();
      }
    }
    return true;
  }
}
