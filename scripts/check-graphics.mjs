import assert from 'node:assert/strict';
import { openShot } from './shot.mjs';

async function exercise(mobile) {
  const shot = await openShot({ mobile, timeout: 90000 });
  const { page, waitReady } = shot;
  try {
    await page.evaluate(async () => {
      await __vv.apply({ pos: [2468, -2984, 90], snap: true, vehicle: 'car', time: 15, weather: 'clear', pixelRatio: 0.9 });
      __vv.brakeHold(true);
    });
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('vv.save'))?.session);
    const lose = async () => {
      // getExtension returns null during loss. Keep the handle from the live context.
      const extension = await page.evaluateHandle(() => __vv.renderer.getContext().getExtension('WEBGL_lose_context'));
      await extension.evaluate(ext => {
        if (!ext) throw Error('WEBGL_lose_context unavailable');
        ext.loseContext();
      });
      await page.waitForSelector('#vv-crash button.primary', { visible: true, timeout: 5000 });
      const stopped = await page.evaluate(() => __vv.state().render.frame);
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(await page.evaluate(() => __vv.state().render.frame), stopped);
      assert.equal(await page.evaluate(() => __vv.renderer.getContext().isContextLost()), true);
      return { stopped, extension };
    };
    for (const background of [false, true]) {
      const { stopped, extension } = await lose();
      const checkpoint = await saved();
      assert.equal(checkpoint.vehicle, 'car');
      assert.ok(Math.hypot(checkpoint.x - 2468, checkpoint.z + 2984) < 10);
      const viewport = page.viewport();
      await page.setViewport({ ...viewport, width: viewport.height, height: viewport.width });
      const cover = background ? await page.browser().newPage() : null;
      if (cover) await page.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
      await extension.evaluate(ext => new Promise(resolve => {
        const gl = __vv.renderer.getContext();
        gl.canvas.addEventListener('webglcontextrestored', () => resolve(true), { once: true });
        ext.restoreContext();
      }));
      await extension.dispose();
      if (cover) {
        assert.equal(await page.evaluate(() => __vv.state().render.frame), stopped);
        await cover.close();
        await page.bringToFront();
      }
      await page.waitForFunction(n => __vv.state().render.frame > n + 4, { timeout: 30000 }, stopped);
      const result = await page.evaluate(async () => {
        const tick = () => new Promise(resolve => requestAnimationFrame(() => resolve(__vv.state().render.frame)));
        const start = await tick();
        let end;
        for (let i = 0; i < 12; i++) end = await tick();
        const gl = __vv.renderer.getContext();
        const { render, quality, pos } = __vv.state();
        return {
          frames: end - start, pos, calls: render.calls, dpr: quality.pixelRatio,
          size: [gl.drawingBufferWidth, gl.drawingBufferHeight],
          dialog: !!document.querySelector('#vv-crash'), nan: __vv.nanCheck().pixels,
        };
      });
      console.log({ mobile, background, ...result });
      assert.equal(result.frames, 12, 'exactly one game frame per animation tick');
      assert.equal(result.dialog, false);
      assert.equal(result.nan, 0);
      assert.ok(result.calls > 0);
      assert.equal(result.dpr, 0.9);
      assert.deepEqual(result.size, [viewport.height, viewport.width].map(n => Math.floor(n * 0.9)));
      assert.ok(Math.hypot(result.pos[0] - checkpoint.x, result.pos[2] - checkpoint.z) < 2);
      assert.equal((await saved()).vehicle, checkpoint.vehicle);
    }
    await lose();
    const checkpoint = await saved();
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#vv-crash button.primary')]);
    await waitReady();
    const { pos, vehicle } = await page.evaluate(() => __vv.state());
    assert.equal(vehicle, checkpoint.vehicle);
    assert.ok(Math.hypot(pos[0] - checkpoint.x, pos[2] - checkpoint.z) < 3);
    assert.equal(await page.$('#vv-crash'), null);
    assert.deepEqual(shot.problems.filter(p => !p.includes('[crash:graphics] Error: WebGL context lost')), []);
    console.log('Restart and save OK');
  } finally {
    await shot.close();
  }
}

for (const mobile of [true, false]) await exercise(mobile);
