// Builds capture-scenes.json: a save with some progress, the list on the map, and a card at night.
import { writeFileSync } from 'node:fs';
const fn = (f) => `(${f.toString()})()`;
const seed = fn(async () => {
  __vv.progress('reset'); __vv.achievements('reset');
  const doc = __vv.progress().doc;
  const now = Date.now();
  for (const id of ['osp', 'kosciol', 'szkola', 'halny', 'boisko']) doc.discoveries[id] = { mover: 'car', at: now };
  doc.stats = { 'dist.car': 23400, 'dist.roadbike': 25600, 'dist.foot': 2100, 'dist.boat': 6200, 'dist.swim': 80, 'dist.fog': 3100, 'max.drift': 64, 'max.carKmh': 203, 'max.roadbikeKmh': 41, 'max.bumpKmh': 52, 'dist.nightBike': 1300 };
  doc.achievements = {};
  __vv.progress({ merge: JSON.stringify(doc) });
  await __vv.frames(10);
  return __vv.achievements().ids;
});
const scenes = [
  { name: 'map-achievements', vehicle: 'car', pos: [-418, 700, 0], snap: true, time: 15.3, weather: 'clear', eval: `(async () => { await (${seed}); __vv.achievementsPanel(true); await __vv.frames(20); return __vv.achievements(); })()` },
  { name: 'unlock-card-night', vehicle: 'roadbike', pos: [-240, 260, 0], snap: true, time: 22.5, weather: 'clear', eval: `(async () => { __vv.map(false); __vv.achievements({ earn: 'night' }); await __vv.frames(40); return __vv.achievements().card; })()` },
];
writeFileSync(new URL('./capture-scenes.json', import.meta.url), JSON.stringify(scenes, null, 2));
