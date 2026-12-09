import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as THREE from 'three';

async function load(path) {
  const result = await build({ entryPoints: [path], bundle: true, write: false, format: 'esm', platform: 'node', external: ['three', 'three/*'] });
  const compiled = result.outputFiles[0].text.replace(/from "(three[^"]*)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}
const { AdaptiveRenderResolution, resizeRenderSurface } = await load('src/renderQuality.ts');
const { MoodFilter } = await load('src/world/MoodFilter.ts');
function run(controller, seconds, fps, active = true) {
  let changes = 0;
  for (let frame = 0; frame < Math.round(seconds * fps); frame++) changes += Number(controller.observeFrame(1 / fps, active));
  return changes;
}
const fastPhone = new AdaptiveRenderResolution(true, 3);
assert.equal(fastPhone.pixelRatio, 1.5, 'cap starts at existing high mobile quality');
assert.equal(run(fastPhone, 60, 120), 0, 'a strong phone keeps full initial resolution');
const coldPhone = new AdaptiveRenderResolution(true, 3);
assert.equal(run(coldPhone, 3, 30), 0, 'settling and sustained-load window prevent immediate downgrade');
assert.equal(run(fastPhone, 1.5, 30), 0, 'a brief slowdown does not immediately downgrade');
assert.equal(run(fastPhone, 1.2, 30), 1);
assert.equal(fastPhone.pixelRatio, 1.35);
run(fastPhone, 40, 30);
assert.equal(fastPhone.pixelRatio, 0.9, 'persistent load has a bounded lower limit');
assert.equal(run(fastPhone, 10, 30), 0, 'no target reallocations once minimum is reached');
assert.equal(run(fastPhone, 8, 60), 0, 'recovery waits much longer than downgrading');
assert.equal(fastPhone.pixelRatio, 0.9);
run(fastPhone, 60, 60);
assert.equal(fastPhone.pixelRatio, 1.5, 'quality gradually recovers when sustained headroom returns');

const spike = new AdaptiveRenderResolution(true, 3);
run(spike, 3, 60);
assert.equal(spike.observeFrame(0.1, true), false);
assert.equal(run(spike, 5, 60), 0, 'one slow frame does not lower quality');
assert.equal(spike.pixelRatio, 1.5);
run(spike, 5, 30);
const held = spike.pixelRatio;
assert.equal(run(spike, 30, 50), 0, 'neutral frame times stay inside hysteresis rather than oscillating');
assert.equal(spike.pixelRatio, held);

const background = new AdaptiveRenderResolution(true, 3);
run(background, 3, 30);
for (const seconds of [1, 10, 0, -1, NaN, Infinity]) assert.equal(background.observeFrame(seconds, true), false);
assert.equal(run(background, 60, 4, false), 0, 'boot, paused and hidden frames cannot lower quality');
assert.equal(background.pixelRatio, 1.5);
assert.equal(run(background, 3, 30), 0, 'resuming starts a fresh settling window');
assert.equal(background.observeFrame(2, true), false, 'a long foreground resume interval is discarded');
assert.equal(background.pixelRatio, 1.5);

const desktop = new AdaptiveRenderResolution(false, 3);
assert.equal(desktop.pixelRatio, 2);
assert.equal(run(desktop, 90, 15), 0, 'mobile adaptation does not silently change desktop rendering');
desktop.updateDevicePixelRatio(1);
assert.equal(desktop.pixelRatio, 1);
desktop.updateDevicePixelRatio(3);
assert.equal(desktop.pixelRatio, 2);
for (const native of [0.75, 0.875, 1, 1.234, 3]) {
  const phone = new AdaptiveRenderResolution(true, native);
  run(phone, 30, 30);
  assert(phone.pixelRatio <= native);
  run(phone, 90, 60);
  assert.equal(phone.pixelRatio, Math.min(native, 1.5), 'fractional native DPR recovers exactly without repeated resize requests');
  assert.equal(run(phone, 30, 60), 0);
  phone.updateDevicePixelRatio(0.8);
  assert.equal(phone.pixelRatio, 0.8);
}

// Construct the real compositor without a WebGL context. This verifies Three's actual
// render target/pass sizing and sample counts, including the first frame before resize.
for (const mobile of [false, true]) {
  const ratio = mobile ? 1.5 : 2;
  const renderer = {
    width: 844, height: 390, ratio,
    domElement: { style: { width: '', height: '' } },
    getPixelRatio() { return this.ratio; },
    getDrawingBufferSize(out) { return out.set(this.width * this.ratio, this.height * this.ratio).floor(); },
    setDrawingBufferSize(width, height, pixelRatio) { this.width = width; this.height = height; this.ratio = pixelRatio; },
  };
  const mood = new MoodFilter(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), mobile);
  function verify(width, height, pixelRatio) {
    const physicalWidth = Math.floor(width * pixelRatio), physicalHeight = Math.floor(height * pixelRatio);
    assert.equal(mood.composer._pixelRatio, 1, 'physical target dimensions do not get a second DPR multiplier');
    for (const target of [mood.composer.renderTarget1, mood.composer.renderTarget2]) {
      assert.equal(target.width, physicalWidth);
      assert.equal(target.height, physicalHeight);
      assert.equal(target.samples, mobile ? 2 : 4, 'main scene keeps MSAA while reducing mobile multisample memory');
      assert.equal(target.texture.type, THREE.HalfFloatType, 'HDR day/night highlights are preserved');
    }
    const bloomScale = mobile ? 0.5 : 1;
    assert.equal(mood.bloomPass.renderTargetBright.width, Math.round(physicalWidth * bloomScale / 2));
    assert.equal(mood.bloomPass.renderTargetBright.height, Math.round(physicalHeight * bloomScale / 2));
    assert.equal(mood.bloomPass.renderTargetsHorizontal[0].width, mood.bloomPass.renderTargetBright.width);
  }
  verify(844, 390, ratio);
  for (const [width, height, pixelRatio] of [[390, 844, ratio], [844, 390, 1.2], [393, 852, 0.9]]) {
    resizeRenderSurface(renderer, mood, width, height, pixelRatio);
    verify(width, height, pixelRatio);
    assert.equal(renderer.ratio, pixelRatio);
    assert.equal(renderer.domElement.style.width, `${width}px`, 'full CSS/UI viewport stays unchanged');
    assert.equal(renderer.domElement.style.height, `${height}px`);
  }
  const weather = { cloudCover: 0.9, rainIntensity: 0.6, fogDensity: 0.4, stormLevel: 0.3, lightningFlash: 0.1 };
  for (const hour of [0, 6, 12, 18]) {
    mood.update(1 / 60, hour, hour, weather);
    assert(Number.isFinite(mood.gradePass.uniforms.uExposure.value));
    assert(mood.bloomPass.strength > 0, 'reduced bloom resolution retains weather/night glow');
  }
  for (const pass of mood.composer.passes) pass.dispose();
  mood.composer.dispose();
}
console.log('Render quality: high-quality start, sustained slow-frame adaptation, bounded DPR, spike/pause/resume protection, slow recovery and desktop stability passed; real HDR/MSAA/bloom targets stay synchronized on initial Retina render, adaptive resize and orientation changes.');
