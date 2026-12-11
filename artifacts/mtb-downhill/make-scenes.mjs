// Writes the capture scenes for the MTB trails from src/world/mtbTrails.json: fixed aerials over
// the valley below Przełęcz Przegibek (the same frames before and after) and a rider's-eye view on
// each trail at 25 % and 60 % of its length (the trail's own place, so it moves with the line).
//   node artifacts/mtb-downhill/make-scenes.mjs > artifacts/mtb-downhill/scenes.json
import { readFileSync } from 'node:fs';
const T = JSON.parse(readFileSync(new URL('../../src/world/mtbTrails.json', import.meta.url), 'utf8')).trails;
const base = { time: 11, weather: 'clear' };
const scenes = [
  { name: 'aerial-se', ...base, vehicle: 'mtb', pos: [-2800, -8300, 270], cam: [-2250, 620, -7850], look: [-2850, 230, -8350], fov: 50, ui: false },
  { name: 'aerial-n', ...base, vehicle: 'mtb', pos: [-2800, -8300, 270], cam: [-2750, 700, -8950], look: [-2800, 220, -8250], fov: 50, ui: false },
  { name: 'aerial-top', ...base, vehicle: 'mtb', pos: [-2800, -8300, 270], cam: [-2760, 1150, -8290], look: [-2760, 200, -8300], fov: 50, ui: false },
];
for (const t of T) {
  const P = t.points;
  const S = [0];
  for (let i = 1; i < P.length; i++) S.push(S[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  for (const f of [0.25, 0.6]) {
    const i = S.findIndex((s) => s >= S[S.length - 1] * f);
    const a = P[Math.max(0, i - 2)];
    const b = P[Math.min(P.length - 1, i + 2)];
    const heading = (Math.atan2(-(b[0] - a[0]), -(b[1] - a[1])) * 180) / Math.PI;
    scenes.push({ name: `${t.id}-${Math.round(f * 100)}`, ...base, vehicle: 'mtb', pos: [Math.round(P[i][0] * 10) / 10, Math.round(P[i][1] * 10) / 10, Math.round(heading)], cam: null, ui: false });
  }
}
console.log(JSON.stringify(scenes, null, 1));
