// Builds play-scenes.json: achievements earned through real play driven by the debug API.
import { writeFileSync } from 'node:fs';
const fn = (f) => `(${f.toString()})()`;
const wait = `const wait = async (cond, ms) => { const t = performance.now(); while (!cond() && performance.now() - t < ms) await __vv.frames(10); return cond(); };`;
const scenes = [
  {
    name: 'fog-run-start', vehicle: 'car', pos: [-262.3, 205.2, 0], time: 14, weather: 'fog', ui: true,
    eval: fn(async () => {
      __vv.progress('reset'); __vv.discoveries(true); __vv.runs('reset'); __vv.achievements('reset');
      const g = __vv.runs().gates.find((x) => x.id === 'zywiec');
      await __vv.apply({ pos: [g.x, g.z, (g.h * 180) / Math.PI] });
      return { ach: __vv.achievements().ids };
    }),
  },
  {
    name: 'fog-run-midway',
    eval: `(async () => { ${wait}
      await wait(() => __vv.runs().phase === 'running', 12000);
      __vv.autopilot({ run: 'zywiec' });
      const ok = await wait(() => __vv.achievements().ids.includes('fog'), 400000);
      const r = __vv.runs(); const a = __vv.achievements();
      return { fogEarned: ok, phase: r.phase, card: a.card, panel: r.panel, fogKm: a.stats['dist.fog'] };
    })()`,
  },
  {
    name: 'unlock-notice-desktop',
    eval: `(async () => { ${wait}
      await wait(() => __vv.runs().phase !== 'running', 400000);
      const r = __vv.runs();
      await wait(() => __vv.achievements().card.shown !== null, 8000);
      __vv.autopilot(null);
      await __vv.frames(30);
      return { phase: r.phase, best: r.best.zywiec, card: __vv.achievements().card, paint: __vv.runs().paint, ach: __vv.achievements().ids, stats: __vv.achievements().stats };
    })()`,
  },
  {
    name: 'teleports-add-nothing',
    eval: `(async () => { ${wait}
      await wait(() => __vv.achievements().card.shown === null && __vv.achievements().card.queued.length === 0, 30000);
      const before = __vv.achievements().stats;
      await __vv.apply({ pos: [1500, 2500, 0], snap: true });
      await __vv.frames(30);
      __vv.mapJump(-400, 300);
      await __vv.frames(400);
      await __vv.apply({ pos: [-3000, -8000, 0], snap: true });
      await __vv.frames(30);
      const after = __vv.achievements().stats;
      const diff = {}; for (const k of Object.keys(after)) if (k.startsWith('dist.')) diff[k] = Math.round(((after[k] ?? 0) - (before[k] ?? 0)) * 10) / 10;
      return { diff };
    })()`,
  },
  {
    name: 'dam-crest', vehicle: 'car', pos: [2470, -2975, 200], time: 14, weather: 'clear',
    eval: `(async () => { ${wait}
      __vv.autopilot({ points: [[2470, -2975], [2467.7, -2984.3], [2440.4, -3045.3], [2422.4, -3079.6], [2404.8, -3092.7], [2300, -3110], [2190, -3120], [2150, -3125]], maxKmh: 50 });
      const ok = await wait(() => __vv.achievements().ids.includes('dam'), 90000);
      __vv.autopilot(null);
      return { dam: ok, card: __vv.achievements().card };
    })()`,
  },
  {
    name: 'lake-crossing', vehicle: 'boat', pos: [620, -170, 100], time: 14, weather: 'clear',
    eval: `(async () => { ${wait}
      __vv.autopilot({ points: [[620, -170], [1200, -350], [2000, -600], [2850, -800]], maxKmh: 70 });
      const ok = await wait(() => __vv.achievements().ids.includes('lake'), 300000);
      __vv.autopilot(null);
      await wait(() => __vv.achievements().card.shown !== null, 8000);
      return { lake: ok, card: __vv.achievements().card, paint: __vv.runs().paint, boatKm: __vv.achievements().stats['dist.boat'] };
    })()`,
  },
  {
    name: 'pass-at-night', vehicle: 'roadbike', time: 22.5, weather: 'clear',
    eval: `(async () => { ${wait}
      const r = __vv.runRoute('przegibek', 4);
      const pts = r.points.slice(-60).map((p) => [p[0], p[2]]);
      const p0 = r.points[r.points.length - 60];
      await __vv.apply({ pos: [p0[0], p0[2], (p0[3] * 180) / Math.PI] });
      __vv.autopilot({ points: pts });
      const ok = await wait(() => __vv.achievements().ids.includes('pass'), 200000);
      __vv.autopilot(null);
      await wait(() => __vv.achievements().card.shown === 'Tour de Przegibek', 15000);
      return { pass: ok, card: __vv.achievements().card, nightKm: __vv.achievements().stats['dist.nightBike'], dark: __vv.state().dark };
    })()`,
  },
  {
    name: 'two-tab-merge',
    eval: `(async () => { ${wait}
      __vv.progress('flush');
      const mine = __vv.progress().doc;
      const g = __vv.runs().gates;
      const zy = g.find((x) => x.id === 'zywiec');
      const other = JSON.parse(JSON.stringify(mine));
      other.discoveries.zapora = { mover: 'boat', at: 5 };
      other.discoveries.osp = { mover: 'foot', at: 1 };
      other.runs.best.zywiec = (mine.runs.best.zywiec ?? 999) - 10; other.runs.rev.zywiec = zy.rev;
      other.runs.best.pomost = 999; other.runs.rev.pomost = g.find((x) => x.id === 'pomost').rev;
      other.achievements['km-boat'] = 3; other.achievements['removed-ach'] = 4;
      other.stats['dist.car'] = 1; other.stats['max.carKmh'] = 215;
      __vv.progress({ merge: JSON.stringify(other) });
      const after = __vv.progress();
      // A write by the other tab whose storage event has not arrived: our next write adds our own increments on top
      __vv.autopilot({ points: [[-400, 300], [-200, 300]] });
      await __vv.frames(120);
      __vv.autopilot(null);
      const pending = __vv.progress().pending['dist.car'] ?? 0;
      const stored = JSON.parse(localStorage.getItem('vv.save'));
      stored.stats['dist.car'] = (after.doc.stats['dist.car'] ?? 0) + 5000;
      localStorage.setItem('vv.save', JSON.stringify(stored));
      __vv.progress('flush');
      const final = __vv.progress();
      return {
        merges: after.status.merges, found: __vv.discoveries().ids, oszMover: after.doc.discoveries.osp, bestZywiec: __vv.runs().best.zywiec, bestPomost: __vv.runs().best.pomost,
        ach: __vv.achievements().ids, removedKept: after.doc.achievements['removed-ach'], vmax: after.doc.stats['max.carKmh'],
        counter: { base: after.doc.stats['dist.car'], pending, storedByOther: stored.stats['dist.car'], final: final.doc.stats['dist.car'], expected: stored.stats['dist.car'] + pending },
      };
    })()`,
  },
  {
    name: 'persist-after-reload', reload: true, vehicle: 'car', pos: [-418, 700, 0], snap: true, time: 15.3, weather: 'clear',
    eval: `(async () => { await __vv.frames(60); const a = __vv.achievements(); return { earned: a.ids, stats: a.stats, found: __vv.discoveries().ids, best: __vv.runs().best, paint: __vv.runs().paint, frozen: __vv.frozen(), render: __vv.state().render }; })()`,
  },
];
writeFileSync(new URL('./play-scenes.json', import.meta.url), JSON.stringify(scenes, null, 2));
