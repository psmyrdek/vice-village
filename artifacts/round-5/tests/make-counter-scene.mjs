import { writeFileSync } from 'node:fs';
const scenes = [{
  name: 'counter-merge', vehicle: 'car', time: 14, weather: 'clear',
  eval: `(async () => {
    const r = __vv.runRoute('zywiec', 4);
    const pts = r.points.slice(20, 120).map((p) => [p[0], p[2]]);
    const p0 = r.points[20];
    await __vv.apply({ pos: [p0[0], p0[2], (p0[3] * 180) / Math.PI] });
    __vv.progress('flush');
    const base = __vv.progress().doc.stats['dist.car'] ?? 0;
    __vv.autopilot({ points: pts, maxKmh: 60 });
    await __vv.frames(240);
    __vv.autopilot(null);
    const pending = __vv.progress().pending['dist.car'] ?? 0;
    // The other tab wrote (its storage event not yet here): base + 5000
    const stored = JSON.parse(localStorage.getItem('vv.save'));
    stored.stats['dist.car'] = base + 5000;
    localStorage.setItem('vv.save', JSON.stringify(stored));
    __vv.progress('flush');
    const fin = __vv.progress().doc.stats['dist.car'];
    const inStorage = JSON.parse(localStorage.getItem('vv.save')).stats['dist.car'];
    return { base, pending, otherTab: base + 5000, final: fin, inStorage, ok: Math.abs(fin - (base + 5000 + pending)) < 1e-6 && pending > 10 };
  })()`,
}];
writeFileSync(new URL('./counter-scene.json', import.meta.url), JSON.stringify(scenes, null, 2));
