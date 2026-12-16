// The same instant of the same drive, from the side: node .../shots.mjs <prefix, e.g. artifacts/wheels-on-ground/before-> [--mobile]
import { writeFileSync } from 'node:fs';
import { openShot } from '../../../scripts/shot.mjs';
const [prefix, mobile] = process.argv.slice(2);
const s = await openShot({ mobile: !!mobile, viewport: mobile ? undefined : '1280x720', uncapped: true });
const input = { throttle: 0, brake: 0, steer: 0, handbrake: false, sprint: false, pitch: 0 };
const brake = { ...input, brake: 0.4 };
for (const [name, vehicle, pos, speed, tick, act] of [
  ['kerb-roadbike', 'roadbike', [167, 2, -40], 25, 1, input],
  ['meadow-brake-roadbike', 'roadbike', [-470, 669, 60], 30, 12, brake],
  ['meadow-brake-mtb', 'mtb', [-470, 669, 60], 30, 12, brake],
  ['road-edge-car', 'car', [-435.5, 689.4, 60], 35, 18, input],
]) {
  const image = await s.page.evaluate(async (r) => (await window.__vv.snapshot(r)).image, { scene: { vehicle, pos, time: 13, weather: 'clear' }, speed, tick, hz: 60, input: act, camera: 'side' });
  writeFileSync(`${prefix}${name}.png`, Buffer.from(image.split(',')[1], 'base64'));
}
await Promise.race([s.close(), new Promise((r) => setTimeout(r, 5000))]);
process.exit(0);
