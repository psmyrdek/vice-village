import * as THREE from 'three';

/**
 * Immutable scenery transforms, with ordinary geometry/material animation still allowed.
 * Three's matrixAutoUpdate=false avoids composing local matrices but still walks every
 * descendant each frame. Skip that walk too until membership or the root's world pose
 * changes. Keep moving actors outside this group.
 */
export class StaticSceneryGroup extends THREE.Group {
  private readonly nextWorldMatrix = new THREE.Matrix4();
  private readonly lastWorldMatrix = new THREE.Matrix4();
  private membershipChanged = true;

  public override add(...objects: THREE.Object3D[]): this {
    for (const object of objects) {
      object.traverse((child) => {
        // Respect explicitly authored matrices as well as ordinary position/rotation/scale.
        if (child.matrixAutoUpdate) child.updateMatrix();
        child.matrixAutoUpdate = false;
      });
    }
    this.membershipChanged = true;
    return super.add(...objects);
  }

  public override remove(...objects: THREE.Object3D[]): this {
    this.membershipChanged = true;
    return super.remove(...objects);
  }

  public override updateMatrixWorld(_force?: boolean): void {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.parent) {
      this.nextWorldMatrix.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    } else {
      this.nextWorldMatrix.copy(this.matrix);
    }

    // Ancestors (including Scene) force their children on every render even when their
    // transforms are unchanged. Compare the actual world matrix instead of that flag.
    if (!this.membershipChanged && this.nextWorldMatrix.equals(this.lastWorldMatrix)) {
      this.matrixWorldNeedsUpdate = false;
      return;
    }
    super.updateMatrixWorld(true);
    // Keep a separate cache: getWorldPosition()/updateWorldMatrix() can update only
    // this root ahead of a render, without updating its descendants.
    this.lastWorldMatrix.copy(this.matrixWorld);
    this.membershipChanged = false;
  }
}
