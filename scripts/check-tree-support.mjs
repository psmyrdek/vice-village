import assert from 'node:assert/strict';
import * as THREE from 'three';
import {readFile,writeFile} from 'node:fs/promises';
import {loadWorld} from './world-test-support.mjs';
const m=await loadWorld();
const material=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
// Closed triangle surfaces, ray parity; deduplicate coincident edge intersections.
function inside(geometry,point,matrix=new THREE.Matrix4()) {
  const mesh=new THREE.Mesh(geometry,material);mesh.matrixAutoUpdate=false;mesh.matrix.copy(matrix);mesh.updateMatrixWorld(true);
  const ray=new THREE.Raycaster(point,new THREE.Vector3(0.813,0.337,0.475).normalize());
  const hits=ray.intersectObject(mesh).map(h=>h.distance).filter((d,i,a)=>i===0||Math.abs(d-a[i-1])>1e-5);
  return hits.length%2===1;
}
let supports=0,variants=0,verticesBefore=0,verticesAfter=0;
const gaps=[];
for(const [species,count] of Object.entries(m.TREE_VARIANTS))for(let v=0;v<count;v++) {
  variants++;
  const parts=m.buildTreeParts(species,v),stem=parts[0];
  const branches=parts.filter(p=>p.userData.support);
  const crowns=parts.filter(p=>p.userData.crownCentre);
  assert.equal(branches.length,crowns.length,`${species}/${v}: every leaf mass has a woody path`);
  verticesBefore+=parts.filter(p=>!p.userData.support).reduce((n,p)=>n+p.attributes.position.count,0);
  verticesAfter+=parts.reduce((n,p)=>n+p.attributes.position.count,0);
  stem.computeBoundingBox();
  for(const branch of branches){
    const {start,end,crown}=branch.userData.support;
    assert(inside(stem,new THREE.Vector3(...start)),`${species}/${v}: branch starts inside actual bent stem triangles`);
    assert(inside(parts[crown],new THREE.Vector3(...end)),`${species}/${v}: branch ends inside actual leaf triangles`);
    // Shared affine transforms preserve attachment, including extreme size, stretch and lean.
    for(const scale of [0.75,1,1.9])for(const lean of [-0.045,0.045]) {
      const matrix=new THREE.Matrix4().compose(new THREE.Vector3(123,17,-456),new THREE.Quaternion().setFromEuler(new THREE.Euler(lean,1.7,-lean)),new THREE.Vector3(scale,scale*1.3,scale));
      assert(inside(stem,new THREE.Vector3(...start).applyMatrix4(matrix),matrix));
      assert(inside(parts[crown],new THREE.Vector3(...end).applyMatrix4(matrix),matrix));
    }
    supports++;
  }
  // Reproduce the original gap with the unchanged stem/crown triangles and no added supports.
  for(const crown of crowns) {
    crown.computeBoundingBox();
    const gap=crown.boundingBox.min.y-stem.boundingBox.max.y;
    if(gap>0.01)gaps.push({species,variant:v,verticalSeparationM:+gap.toFixed(4)});
  }
  parts.forEach(p=>p.dispose());
}
assert(gaps.some(g=>g.species==='poplar'&&g.verticalSeparationM>1),'mutation sensitivity: removing supports restores a measurable poplar air gap');
// Outer chunks use their real instanced cone/trunk geometry, not the species kit.
const ws=Object.create(m.WorldStreamer.prototype);
const chunk=ws.buildChunkScene('5_2',{cx:5,cz:2,roads:[],buildings:[],bridges:[]});
const meshes=chunk.group.children.filter(c=>c.isInstancedMesh);
assert.equal(meshes.length,2,'outer generator stays two instanced draws');
const [trunks,crowns]=meshes;
assert(trunks.count>0);
for(let i=0;i<trunks.count;i++) {
  const tm=new THREE.Matrix4(),cm=new THREE.Matrix4();trunks.getMatrixAt(i,tm);crowns.getMatrixAt(i,cm);
  // At local y=.8 the cylinder's core is also inside the lower cone: a real shared volume.
  const p=new THREE.Vector3(0,.8,0).applyMatrix4(tm);
  assert(inside(trunks.geometry,p,tm));assert(inside(crowns.geometry,p,cm));
}
const report={variants,supports,drawCallsBefore:variants,drawCallsAfter:variants,verticesBefore,verticesAfter,originalCrownsAboveStem:gaps,outerInstances:trunks.count};
await writeFile('artifacts/world-collisions/trees.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
