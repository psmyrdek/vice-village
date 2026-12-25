// Run with node scripts/check-canopy.mjs. Validate the same merged variants
// used by the village and streamed forests, independent of the current view.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Vector3 } from 'three';

const { outputFiles } = await build({
  entryPoints: ['src/world/TreeBuilder.ts'], platform: 'node', bundle: true, write: false, format: 'esm',
});
const trees = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const texture = trees.treeMaterial().map;
assert.equal(texture.image.data.length, 1024 * 512 * 4);
const a = new Vector3(), b = new Vector3(), c = new Vector3();
let count = 0;
for (const [species, variants] of trees.treeVariants()) {
  for (let variant = 0; variant < variants; variant++) {
    const id = species + '-' + variant;
    const geo = trees.treeVariantGeometry(species, variant);
    const { crownBase, trunkTop } = geo.userData.treeAnatomy;
    assert.ok(crownBase !== null && crownBase <= trunkTop[1], id + ' detached crown');
    const { position, uv, normal, color } = geo.attributes;
    for (const attr of [position, uv, normal, color]) {
      assert.equal(attr.count, position.count, id);
      assert.ok(attr.array.every(Number.isFinite), id + ' invalid attribute');
    }
    assert.ok(uv.array.every(v => v >= 0 && v <= 1), id + ' outside atlas');
    assert.equal(geo.index, null, id);
    for (let j = 0; j < position.count; j += 3) {
      a.fromBufferAttribute(position, j);
      b.fromBufferAttribute(position, j + 1).sub(a);
      c.fromBufferAttribute(position, j + 2).sub(a);
      assert.ok(b.cross(c).lengthSq() > 1e-12, id + ' collapsed triangle ' + j / 3);
    }
    count++;
  }
}
console.log(count + ' tree variants passed canopy geometry and texture checks.');
