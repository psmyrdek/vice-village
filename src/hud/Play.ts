import { LOOPS, type Loop, type LoopRace } from '../world/Loops';
import { moverIconSvg, moverCss } from './moverIcons';
import { dailyCup, MEDAL_POINTS, RUN_SITES, type RunSite, type RunTracker, formatRunTime } from '../world/Runs';
import { progress } from '../save/ProgressStore';
import './play.css';

export class Play {
  private panel = document.createElement('section');
  private chip = document.createElement('div');
  private label = document.createElement('b');
  private detail = document.createElement('span');
  private arrow = document.createElement('i');
  private resultUntil = 0;

  last: RunSite | null = null;
  private tab = 0;
  constructor(private race: LoopRace, private choose: (route: Loop | null) => void,
    private runs: RunTracker, private launch: (site: RunSite) => void) {
    const modal = document.querySelector('.map-modal')!;
    const btn = document.createElement('button');
    btn.className = 'map-shortcut play-open';
    btn.textContent = '⚑ Zawody';
    modal.querySelector('.map-shortcuts')!.prepend(btn);
    btn.onclick = () => this.open();
    this.panel.className = 'play-panel';
    this.panel.hidden = true;
    modal.querySelector('.map-card')!.append(this.panel);
    new MutationObserver(() => {
      if (modal.classList.contains('hidden')) this.panel.hidden = true;
    }).observe(modal, { attributes:true, attributeFilter:['class'] });
    this.chip.className = 'loop-chip';
    this.chip.hidden = true;
    this.arrow.textContent = '➤';
    this.chip.append(this.arrow, this.label, this.detail);
    document.getElementById('hud')!.append(this.chip);
  }

  private open() {
    this.panel.hidden = false;
    this.panel.innerHTML = '<header>⚑ Zawody<button aria-label="Wróć do mapy">×</button></header>';
    this.panel.querySelector('button')!.onclick = () => this.panel.hidden = true;
    if (this.race.active) this.row('Przerwij', this.race.route!.name, '×', () => this.choose(null));
    const last = this.last;
    if (last) this.row('↻ Powtórz', last.run.finishName, '▶', () => this.launch(last));
    const nav = document.createElement('nav');
    this.panel.append(nav);
    ['Pętle','Odcinki','Puchar dnia'].forEach((label,i) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.setAttribute('aria-pressed', String(i === this.tab));
      btn.onclick = () => { this.tab = i; this.open(); };
      nav.append(btn);
    });
    this.panel.scrollTop = 0;
    if (this.tab === 2) {
      const now = new Date();
      const cup = dailyCup(now);
      this.heading(now.toLocaleDateString('pl-PL', {day:'numeric', month:'long'}) + '   ·   ★ ' + cup.points + '/9');
      for (const leg of cup.legs) this.runRow(leg.site, leg.time, leg.medal ? MEDAL_POINTS[leg.medal] : 0);
      return;
    }
    if (this.tab === 1) {
      for (const site of RUN_SITES) this.runRow(site);
      return;
    }
    for (const route of LOOPS) {
      const best = progress.doc.loops[route.id];
      this.row(route.name, route.stops.slice(0,3).map(p=>p.name).join(' → '), best ? formatRunTime(best) : '↻', () => this.choose(route));
    }
  }

  private runRow(site: RunSite, today?: number, stars?: number) {
    const run = site.run;
    const time = stars === undefined ? this.runs.bestOf(run.id) : today;
    const b = this.row(run.finishName, Math.round(run.route.length) + ' m · ★ ' + formatRunTime(run.medals[0]),
      time ? formatRunTime(time) : '▶', () => this.launch(site));
    if (stars !== undefined) {
      const rating = document.createElement('span');
      rating.textContent = '★'.repeat(stars) + '☆'.repeat(3-stars);
      b.querySelector('b')!.append(rating);
    }
    const icon = document.createElement('i');
    icon.style.color = moverCss(run.mover);
    icon.innerHTML = moverIconSvg(run.mover);
    b.prepend(icon);
    b.dataset.run = run.id;
  }

  private heading(name: string) {
    const h = document.createElement('h3');
    h.textContent = name;
    this.panel.append(h);
  }

  private row(name: string, subtitle: string, score: string, action: () => void) {
    const b = document.createElement('button');
    b.className = 'play-entry';
    b.innerHTML = '<strong></strong><small></small><b></b>';
    b.children[0].textContent = name;
    b.children[1].textContent = subtitle;
    b.children[2].textContent = score;
    b.onclick = () => { this.panel.hidden = true; action(); };
    this.panel.append(b);
    return b;
  }

  get visible() { return !this.chip.hidden; }

  update(x: number, z: number, heading: number, enabled: boolean) {
    const r = this.race;
    if (!enabled || !r.route || (!r.active && performance.now() > this.resultUntil)) {
      if (!this.chip.hidden) this.chip.hidden = true;
      if (r.route && !r.active && performance.now() > this.resultUntil) r.start(null);
      return;
    }
    if (this.chip.hidden) this.chip.hidden = false;
    const p = r.target;
    const name = p?.name ?? r.route.name;
    if (this.label.textContent !== name) this.label.textContent = name;
    const dx = (p?.x ?? x)-x, dz = (p?.z ?? z)-z;
    const dist = Math.max(0, Math.ceil(Math.hypot(dx,dz)-(p?.radius ?? 0)));
    const leg = !p ? (r.record ? 'REKORD' : 'META') : r.index ? r.index + '/3' : 'START';
    const line = leg + (p ? ' · ' + dist + ' m' : '') + (r.index ? ' · ' + formatRunTime(r.time) : '');
    if (this.detail.textContent !== line) this.detail.textContent = line;
    const rotation = p ? 'rotate(' + Math.round((heading - Math.atan2(-dx, -dz)) * 180 / Math.PI - 90) + 'deg)' : '';
    if (this.arrow.style.transform !== rotation) this.arrow.style.transform = rotation;
    if (!p && this.arrow.textContent !== '★') this.arrow.textContent = '★';
    if (p && this.arrow.textContent !== '➤') this.arrow.textContent = '➤';
  }

  finish() { this.resultUntil = performance.now() + 6500; }
}
