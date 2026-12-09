import assert from 'node:assert/strict';
import * as THREE from 'three';
import {writeFile,readFile} from 'node:fs/promises';
import {loadWorld,chunks,segments} from './world-test-support.mjs';
const m=await loadWorld();
const base={x:-900,z:500};
assert(!m.isPointInLake(base.x,base.z));
function simulate(kind,position,heading,reverse,colliders,seconds=2){
  const p=kind==='car'?new m.CarPhysics():kind==='walker'?new m.WalkerPhysics():new m.BikePhysics();
  if(kind==='road'||kind==='mtb')p.setBikeType(kind);
  p.reset(position.x,position.z,heading);
  const input={throttle:reverse?0:1,brake:reverse?1:0,steer:0,handbrake:false};
  for(let i=0;i<seconds*120;i++){
    if(kind==='walker')p.update(1/120,input,colliders,[],i/120);
    else p.update(1/120,input,colliders);
  }
  return {x:p.state.position.x,z:p.state.position.z};
}
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
let passes=0,mutations=0;
for(const kind of ['car','road','mtb','walker'])for(const reverse of [false,true])for(const turn of [0,Math.PI/3,Math.PI/2]){
  const c=Math.cos(turn),s=Math.sin(turn);
  const transform=(x,z)=>({x:base.x+c*x+s*z,z:base.z-s*x+c*z});
  const box=m.rotatedBox(base.x,base.z,12,4,Math.PI/4+turn,'fixture:rotated-wall');
  const start=transform(4,6),heading=-Math.PI/4+turn+(reverse?Math.PI:0);
  const empty=simulate(kind,start,heading,reverse,[]);
  const exact=simulate(kind,start,heading,reverse,[box]);
  assert(distance(empty,exact)<1e-6,`${kind} reverse=${reverse} yaw=${turn}: real physics crosses empty corner`);
  const old={...box,oriented:undefined};
  const ghost=simulate(kind,start,heading,reverse,[old]);
  if(turn !== Math.PI/3) {
    assert(distance(empty,ghost)>0.05,`${kind}: test detects injected enclosing AABB`);
    mutations++;
  }
  // Approach perpendicular to the actual long wall, in both movement directions.
  const wallStart=transform(5,5),wallHeading=Math.PI/4+turn+(reverse?Math.PI:0);
  const free=simulate(kind,wallStart,wallHeading,reverse,[],kind==='walker'?6:3);
  const stopped=simulate(kind,wallStart,wallHeading,reverse,[box],kind==='walker'?6:3);
  assert(distance(free,stopped)>.3,`${kind}: the real wall still stops movement`);
  const o=box.oriented,dx=stopped.x-o.x,dz=stopped.z-o.z;
  assert(dx*o.sin+dz*o.cos>o.halfD,`${kind}: cannot drive through the wall`);
  passes++;
}
// Inside a collider must resolve too (bike previously had a zero normal here).
for(const kind of ['car','road','mtb','walker']){
  const box=m.rotatedBox(base.x,base.z,12,4,.7);
  const p=simulate(kind,base,0,false,[box],.1);
  assert(distance(base,p)>1,`${kind}: nonzero escape normal from inside solid`);
}
// The two extractors share atan2(dz,dx). Inspect actual instance axes, not a copied formula.
const raw={x:-900,z:500,w:3,d:4,rot:.4};
const built=m.buildStreamedHouses([raw],[]);
assert.equal(built.colliders.length,1);
const c=built.colliders[0];
assert.equal(c.oriented.halfW,(5.5+.12)/2,'final clamped width drives collision');
assert.equal(c.oriented.halfD,(5+.12)/2,'final clamped depth drives collision');
const wall=built.group.children.find(c=>c.userData.collisionRole==='wall');
const mat=new THREE.Matrix4();wall.getMatrixAt(0,mat);
assert(Math.abs(Math.atan2(mat.elements[8],mat.elements[10])+raw.rot)<1e-6,'instance yaw agrees with OSM convention');
// A road supplied by the neighbour index is used even if own chunk roads are empty.
const all=await chunks();let neighbour=null;
for(const ch of all){
  const own=new Set(segments(ch.data).map(r=>r.id));
  for(const b of ch.data.buildings){
    const near=m.buildingRoads(b.x,b.z,[]).find(r=>!own.has(r.id)&&Math.abs(r.x1-b.x)<25&&Math.abs(r.z1-b.z)<25);
    if(near){neighbour={b,road:near,chunk:ch.file};break;}
  }
  if(neighbour)break;
}
assert(neighbour,'fixture drawn from real adjacent chunk roads');
const r=neighbour.road,mid={x:(r.x1+r.x2)/2,z:(r.z1+r.z2)/2};
const synthetic={...raw,...mid};
const adjacent=m.buildStreamedHouses([synthetic],[]);
assert.equal(adjacent.colliders.length,1,'retain the conflicting house');
assert(distance(mid,adjacent.colliders[0].oriented)>2,'neighbour road displaces final rendered foundation');
const elevated={...m.rotatedBox(base.x,base.z,12,4,0),minY:100,maxY:110};
assert.equal(m.circleBoxContact(base.x,base.z,1,elevated,0),null,'overpass-height separation');
const report={physicsPassages:passes,enclosingBoxMutationsDetected:mutations,dt:1/120,modes:['car','road','mtb','walker'],directions:['forward','reverse'],angles:[0,Math.PI/3,Math.PI/2],neighbour};
await writeFile('artifacts/world-collisions/regressions.json',JSON.stringify(report,null,2)+'\n');
console.log(`Physics: ${passes} free-corner + solid-wall runs; ${mutations} old-box mutations rejected; final dimensions, instance yaw, height and neighbour roads verified.`);
