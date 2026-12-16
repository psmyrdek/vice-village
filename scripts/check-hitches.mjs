// Replay the two different kinds of long frames seen in the Safari driving samples.
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/debug/hitches.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
});
const source = Buffer.from(outputFiles[0].contents).toString('base64');
const { HitchRecorder } = await import('data:text/javascript;base64,' + source);
let now = 100;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now } });
const recorder = new HitchRecorder(
  () => ({ textures: 0, programs: 0, geometries: 0 }),
  () => ({ phase: 'play' })
);

function frame(js, total, chunkMs = 0) {
  recorder.frameStart();
  if (chunkMs) recorder.event('chunk', 'test', chunkMs);
  now += js;
  recorder.frameEnd();
  now += total - js;
}

for (let i = 0; i < 30; i++) frame(19, 33);
frame(20, 68, 3);
frame(80, 106, 65);
frame(19, 33);
assert.deepEqual(recorder.list.map(r => r.cause), ['gpu-or-idle', 'chunk-build']);
assert.equal(recorder.list[0].events[0].ms, 3);
console.log('PASS small streaming slices remain visible without taking the blame for long gaps');
