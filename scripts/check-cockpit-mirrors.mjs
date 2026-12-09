import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as THREE from 'three';

const result = await build({
  entryPoints: ['src/vehicle/NissanSkylineInterior.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', external: ['three'],
});
const source = result.outputFiles[0].text.replace(/from "three"/g, `from ${JSON.stringify(import.meta.resolve('three'))}`);
const { SkylineInterior } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

// Test production methods without constructing the canvas-backed cockpit UI.
function cockpit() {
  return Object.assign(Object.create(SkylineInterior.prototype), {
    group: new THREE.Group(),
    mirrorTarget: new THREE.WebGLRenderTarget(512, 128),
    mirrorCamera: new THREE.PerspectiveCamera(28, 4, 0.4, 900),
    doorMirrorGlasses: new Map(),
  });
}
function rendererFor(interior, scene, { autoUpdate = true, needsUpdate = true, fail = false, fineVegetation } = {}) {
  const previous = new THREE.WebGLCubeRenderTarget(16);
  const renderer = {
    target: previous, face: 3, mip: 2, captures: 0,
    shadowMap: { autoUpdate, needsUpdate },
    getRenderTarget() { return this.target; },
    getActiveCubeFace() { return this.face; },
    getActiveMipmapLevel() { return this.mip; },
    setRenderTarget(target, face = 0, mip = 0) { this.target = target; this.face = face; this.mip = mip; },
    render(actualScene, camera) {
      assert.equal(actualScene, scene);
      assert.equal(camera, interior.mirrorCamera);
      assert.equal(this.target, interior.mirrorTarget);
      assert.equal(scene.matrixWorldAutoUpdate, false, 'mirror capture reuses the main render world transforms');
      assert.equal(this.shadowMap.autoUpdate, false);
      assert.equal(this.shadowMap.needsUpdate, false, 'explicit pending shadow updates are suppressed too');
      if (fineVegetation) assert.equal(fineVegetation.visible, false, 'decorative fine vegetation omitted only during mirror capture');
      this.captures++;
      if (fail) throw new Error('injected mirror render failure');
    },
    assertRestored() {
      assert.equal(this.target, previous);
      assert.equal(this.face, 3, 'active cube face restored');
      assert.equal(this.mip, 2, 'active mip level restored');
      assert.equal(this.shadowMap.autoUpdate, autoUpdate);
      assert.equal(this.shadowMap.needsUpdate, needsUpdate);
    },
  };
  return renderer;
}

for (const fps of [10, 30, 60, 120, 240]) {
  const interior = cockpit(), scene = new THREE.Scene();
  const renderer = rendererFor(interior, scene);
  for (let frame = 0; frame <= fps * 10; frame++) interior.renderMirrors(renderer, scene);
  assert.equal(renderer.captures, fps * 10 + 1, `mirror captures every visible render call at ${fps} FPS`);
  renderer.assertRestored();
  assert.equal(scene.matrixWorldAutoUpdate, true);
  interior.mirrorTarget.dispose();
}

// A hidden/exterior cockpit does no capture, and entering it captures immediately.
{
  const interior = cockpit(), scene = new THREE.Scene(), renderer = rendererFor(interior, scene);
  interior.renderMirrors(renderer, scene);
  assert.equal(renderer.captures, 1);
  interior.group.visible = false;
  for (let frame = 0; frame < 60; frame++) interior.renderMirrors(renderer, scene);
  assert.equal(renderer.captures, 1);
  interior.group.visible = true;
  interior.renderMirrors(renderer, scene);
  assert.equal(renderer.captures, 2, 'vehicle/camera mode switch refreshes immediately');
  interior.renderMirrors(renderer, scene);
  assert.equal(renderer.captures, 3, 'next visible frame also captures without a clock dependency');
  interior.mirrorTarget.dispose();
}

for (const fail of [false, true]) {
  for (const autoUpdate of [false, true]) {
    for (const needsUpdate of [false, true]) {
      for (const worldUpdate of [false, true]) {
        const interior = cockpit(), scene = new THREE.Scene();
        scene.matrixWorldAutoUpdate = worldUpdate;
        const renderer = rendererFor(interior, scene, { autoUpdate, needsUpdate, fail });
        if (fail) {
          assert.throws(() => interior.renderMirrors(renderer, scene), /injected mirror render failure/);
        } else {
          interior.renderMirrors(renderer, scene);
        }
        renderer.assertRestored();
        assert.equal(scene.matrixWorldAutoUpdate, worldUpdate, 'scene update setting restored even after render failure');
        interior.mirrorTarget.dispose();
      }
    }
  }
}

for (const visible of [false, true]) {
  for (const fail of [false, true]) {
    const interior = cockpit(), scene = new THREE.Scene();
    const fineVegetation = new THREE.Group();
    fineVegetation.visible = visible;
    scene.add(fineVegetation);
    const renderer = rendererFor(interior, scene, { fineVegetation, fail });
    if (fail) {
      assert.throws(() => interior.renderMirrors(renderer, scene, fineVegetation), /injected mirror render failure/);
    } else {
      interior.renderMirrors(renderer, scene, fineVegetation);
    }
    assert.equal(fineVegetation.visible, visible, 'original fine vegetation visibility restored after success or failure');
    renderer.assertRestored();
    assert.equal(scene.matrixWorldAutoUpdate, true);
    interior.group.visible = false;
    interior.renderMirrors(renderer, scene, fineVegetation);
    assert.equal(fineVegetation.visible, visible, 'inactive cockpit leaves main-scene vegetation untouched');
    assert.equal(renderer.captures, 1, 'inactive cockpit does no extra capture');
    interior.mirrorTarget.dispose();
  }
}

const close = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} vs ${expected}`);
function verifyCrop(geometry, originalUV, aspect, cameraAspect, centreU, vSpan) {
  const uv = geometry.attributes.uv;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < uv.count; i++) {
    close(uv.getX(i), centreU + aspect / cameraAspect * vSpan * (0.5 - originalUV.getX(i)), 'horizontally mirrored U');
    close(uv.getY(i), 0.5 + vSpan * (originalUV.getY(i) - 0.5), 'vertical crop');
    minU = Math.min(minU, uv.getX(i)); maxU = Math.max(maxU, uv.getX(i));
    minV = Math.min(minV, uv.getY(i)); maxV = Math.max(maxV, uv.getY(i));
  }
  close((maxU - minU) * cameraAspect / (maxV - minV), aspect, 'capture crop preserves glass aspect');
  close((maxU + minU) / 2, centreU, 'left/right slice centre');
  assert(minU >= 0 && maxU <= 1 && minV >= 0 && maxV <= 1, 'crop stays inside capture');
}

for (const cameraAspect of [4, 7]) {
  const interior = cockpit();
  interior.mirrorCamera.aspect = cameraAspect;
  const geometry = new THREE.PlaneGeometry(0.184, 0.04), originalUV = geometry.attributes.uv.clone();
  interior.cropMirrorGlass(geometry, 0.184 / 0.04, 0.5, 0.36);
  verifyCrop(geometry, originalUV, 0.184 / 0.04, cameraAspect, 0.5, 0.36);
  geometry.dispose();

  for (const side of [-1, 1]) {
    const material = new THREE.MeshBasicMaterial({ map: interior.mirrorTarget.texture });
    const fallback = new THREE.PlaneGeometry(0.1642, 0.1061);
    let disposed = 0;
    fallback.addEventListener('dispose', () => disposed++);
    const glass = new THREE.Mesh(fallback, material);
    glass.position.set(side * 0.8716, 0.9755, -0.4101);
    glass.rotation.y = -side * 0.57;
    interior.doorMirrorGlasses.set(side, glass);
    const fitted = new THREE.PlaneGeometry(0.1642, 0.1061);
    fitted.rotateY(-side * 0.57);
    fitted.translate(side * 0.8716, 0.9755, -0.4101);
    const fittedUV = fitted.attributes.uv.clone();
    interior.setDoorMirrorGeometry(side, fitted);
    assert.equal(disposed, 1, 'old fallback geometry disposed exactly once');
    assert.equal(glass.geometry, fitted);
    assert.equal(glass.material, material, 'shared reflection material retained');
    assert(glass.position.equals(new THREE.Vector3()), 'body-local fitted glass clears fallback translation');
    assert(glass.quaternion.equals(new THREE.Quaternion()), 'body-local fitted glass clears fallback rotation');
    verifyCrop(fitted, fittedUV, 0.1642 / 0.1061, cameraAspect, side < 0 ? 0.78 : 0.22, 0.82);
    fitted.dispose(); material.dispose();
  }
  interior.mirrorTarget.dispose();
}
console.log('Cockpit mirrors: every-frame captures at 10/30/60/120/240 FPS, no exterior captures, immediate mode entry, world/shadow/target/vegetation restoration on success and failure, flipped aspect-preserving crops and fitted-glass disposal/pose passed.');
