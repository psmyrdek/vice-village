import * as THREE from 'three';

/**
 * three.js recomputes the local and the world matrix of every object in the scene on every
 * frame, visible or not, moved or not. With a few thousand objects that is a large share of
 * the frame's JavaScript time. The two helpers here take objects out of that work.
 */

const frozen = new Set<THREE.Object3D>();

/**
 * For scenery that never moves again: bakes the current position / rotation / scale of
 * `root` and everything under it into their matrices and stops three.js recomputing them.
 * Call it once the subtree is fully placed. After that, writing to `position`, `rotation`
 * or `scale` of a frozen object has no effect (`findFrozenDrift()` reports such writes), so
 * do not freeze anything that is animated, and call `unfreeze()` when a frozen subtree is
 * disposed.
 *
 * Children of a moving parent may be frozen too: their world matrix still follows the parent.
 */
export function freezeStatic(root: THREE.Object3D): void {
  root.traverse((obj) => {
    obj.updateMatrix(); // also flags the world matrix for one last recompute
    obj.matrixAutoUpdate = false;
    frozen.add(obj);
  });
}

/** Forgets a frozen subtree that is being disposed (streamed tiles and chunks). */
export function unfreeze(root: THREE.Object3D): void {
  root.traverse((obj) => frozen.delete(obj));
}

/**
 * For a subtree that is switched on and off with `visible` (a level of detail, a culled
 * car): while it is hidden its matrices are not updated at all, and the first frame it is
 * shown again they are brought up to date before it is drawn. Reading `matrixWorld` of a
 * hidden object directly would give a stale value; `getWorldPosition()` and the other
 * `getWorld*` calls still work, since they update the chain they need.
 */
export function skipMatricesWhileHidden(obj: THREE.Object3D): void {
  let stale = true;
  obj.updateMatrixWorld = function (this: THREE.Object3D, force?: boolean): void {
    if (!this.visible) {
      stale = true;
      return;
    }
    THREE.Object3D.prototype.updateMatrixWorld.call(this, force || stale);
    stale = false;
  };
}

const probe = new THREE.Matrix4();

/**
 * Debug check: frozen objects in `scene` whose position / rotation / scale no longer match
 * their baked matrix, i.e. something still tries to move them. Returns a path for each.
 */
export function findFrozenDrift(scene: THREE.Object3D, limit = 20): string[] {
  const out: string[] = [];
  scene.traverse((obj) => {
    if (out.length >= limit || !frozen.has(obj)) return;
    probe.compose(obj.position, obj.quaternion, obj.scale);
    const a = probe.elements;
    const b = obj.matrix.elements;
    for (let i = 0; i < 16; i++) {
      if (Math.abs(a[i] - b[i]) > 1e-5) {
        const path: string[] = [];
        for (let p: THREE.Object3D | null = obj; p && p !== scene; p = p.parent) path.unshift(p.name || p.type);
        out.push(path.join('/'));
        return;
      }
    }
  });
  return out;
}

/** Debug count of frozen objects currently in `scene`. */
export function countFrozen(scene: THREE.Object3D): number {
  let n = 0;
  scene.traverse((obj) => {
    if (frozen.has(obj)) n++;
  });
  return n;
}
