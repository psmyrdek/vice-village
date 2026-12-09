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

// --- Tree trunk circle colliders in real mover physics -----------------------
// The fattest legal trunk: the widest circle collider the generator can grow.
const trunkSpot={x:base.x+22,z:base.z+22};
assert(!m.isPointInLake(trunkSpot.x,trunkSpot.z));
let fattest=null;
for(const species of Object.keys(m.TREE_VARIANTS))for(let v=0;v<m.TREE_VARIANTS[species];v++){
  const p={...m.treeInstanceParams(trunkSpot.x,trunkSpot.z,species),variant:v};
  const reach=m.trunkReach(trunkSpot.x,trunkSpot.z,species,p);
  if(!fattest||reach>fattest.reach)fattest={species,variant:v,reach,params:p};
}
const trunk=m.treeCollider(trunkSpot.x,trunkSpot.z,m.getTerrainHeight(trunkSpot.x,trunkSpot.z),fattest.species,fattest.params);
assert(trunk.circle>0.1&&trunk.circle===fattest.reach,'trunk collider is its measured trunk reach');
const probeCar=new m.CarPhysics(),probeBike=new m.BikePhysics(),probeWalker=new m.WalkerPhysics();
const moverSpec={
  car:{r:probeCar.capsuleRadius,span:probeCar.capsuleHalfSpan},
  road:{r:probeBike.bikeRadius,span:0},mtb:{r:probeBike.bikeRadius,span:0},
  walker:{r:probeWalker.radius,span:0},
};
// Heading convention matches the movers: forward = (-sin h, -cos h).
const headingOf=(fx,fz)=>Math.atan2(-fx,-fz);
function crawl(kind,start,heading,colliders,seconds){
  const p=kind==='car'?new m.CarPhysics():kind==='walker'?new m.WalkerPhysics():new m.BikePhysics();
  if(kind==='road'||kind==='mtb')p.setBikeType(kind);
  p.reset(start.x,start.z,heading);
  let minDist=Infinity;
  for(let i=0;i<seconds*120;i++){
    const input={throttle:0.55,brake:0,steer:0,handbrake:false};
    if(kind==='walker')p.update(1/120,input,colliders,[],i/120);else p.update(1/120,input,colliders);
    minDist=Math.min(minDist,Math.hypot(p.state.position.x-trunkSpot.x,p.state.position.z-trunkSpot.z));
  }
  return {x:p.state.position.x,z:p.state.position.z,minDist};
}
let trunkTests=0;
for(const kind of ['car','road','mtb','walker']){
  const {r,span}=moverSpec[kind];
  // Head-on approach at legal speed: the trunk must stop the mover at its
  // surface, never let the centre cross it, never stop far before it.
  const stopEdge=trunk.circle+r+span;
  const run=crawl(kind,{x:trunkSpot.x,z:trunkSpot.z+5},headingOf(0,-1),[trunk],4);
  assert(run.minDist>trunk.circle+r*0.4,`${kind}: crossed into the trunk circle (minDist ${run.minDist})`);
  assert(run.minDist<stopEdge+0.6,`${kind}: ghost contact stopped the mover ${run.minDist} m from a ${trunk.circle} m trunk`);
  // Diagonal pass at a distance the round trunk frees but an AABB trunk
  // (the same broad-phase bounds) would wedge: circle path must equal the
  // empty path exactly; the box mutant must deviate.
  const rcBig=trunk.circle*2+0.4;
  const big={...trunk,circle:rcBig,minX:trunkSpot.x-rcBig,maxX:trunkSpot.x+rcBig,minZ:trunkSpot.z-rcBig,maxZ:trunkSpot.z+rcBig};
  const mutant={...big,circle:undefined,oriented:undefined};
  const L=rcBig+r+0.414*rcBig*0.45;
  const d0=Math.SQRT1_2,perp={x:d0,z:d0};
  const start={x:trunkSpot.x+perp.x*L-d0*4,z:trunkSpot.z+perp.z*L+d0*4};
  const hd=headingOf(d0,-d0);
  const free=crawl(kind,start,hd,[],2.5);
  const round=crawl(kind,start,hd,[big],2.5);
  const square=crawl(kind,start,hd,[mutant],2.5);
  assert(Math.hypot(free.x-round.x,free.z-round.z)<1e-9,`${kind}: round trunk still throws a corner ghost`);
  assert(Math.hypot(free.x-square.x,free.z-square.z)>0.02,`${kind}: AABB mutant failed to wedge — test is blind`);
  // Standing inside the trunk must escape, not stick.
  const stuck=crawl(kind,trunkSpot,0,[trunk],0.4);
  assert(Math.hypot(stuck.x-trunkSpot.x,stuck.z-trunkSpot.z)>0.3,`${kind}: stuck inside the trunk`);
  trunkTests++;
}

// --- NPC scenery probe (sceneryBlockedAhead) ---------------------------------
function routeFixture(points,speed=30){
  const cumLengths=[0];
  for(let i=1;i<points.length;i++)cumLengths.push(cumLengths[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
  return {id:'fixture',name:'fixture',points:points.map(([x,z])=>({x,z})),cumLengths,totalLength:cumLengths.at(-1),speedLimits:points.map(()=>speed)};
}
const straight=routeFixture([[0,0],[80,0]]),curved=routeFixture([[0,0],[12,0],[12,-50]]);
const scratch={};
const probe=(route,dist,speed,wall)=>m.sceneryBlockedAhead(route,dist,speed,2.2,1,0,wall?[wall]:[],scratch,()=>0);
const npcCases=[];
const perpendicularProbeCase=(name,route,dist,speed,wall,want)=>{
  const got=probe(route,dist,speed,wall);
  assert(got===want,`npc probe ${name}: got ${got}, want ${want}`);
  npcCases.push(name);
};
perpendicularProbeCase('wall in lane ahead stops the NPC',straight,0,10,m.rotatedBox(8,0,12,0.4,Math.PI/2,'fixture:wall'),true);
perpendicularProbeCase('beyond braking reach does not',straight,0,0,m.rotatedBox(20,0,12,0.4,Math.PI/2,'fixture:far'),false);
perpendicularProbeCase('beside the lane does not',straight,0,10,m.rotatedBox(8,8,12,0.4,Math.PI/2,'fixture:side'),false);
perpendicularProbeCase('thin wall cannot hide between steps',straight,0,10,m.rotatedBox(8,0,12,0.15,Math.PI/2,'fixture:thin'),true);
perpendicularProbeCase('height-separated wall does not',straight,0,10,{...m.rotatedBox(8,0,12,0.4,Math.PI/2,'fixture:overpass'),minY:50,maxY:60},false);
perpendicularProbeCase('curved path ignores straight-ahead ghost',curved,0,10,m.rotatedBox(24,0,0.4,12,0,'fixture:beyond-corner'),false);
perpendicularProbeCase('curved path sees the wall around the bend',curved,12,10,m.rotatedBox(12,-6,12,0.4,0,'fixture:after-bend'),true);

// --- CollisionDebug overlay ---------------------------------------------------
const scene=new THREE.Scene();
const dbg=new m.CollisionDebug(scene);
const mover={x:0,y:0,z:0};
const nearWall=m.rotatedBox(0,-0.6,4,0.4,0,'fixture:hit-wall');
const trunkFake={...m.rotatedBox(0.8,0.2,1,1,0,'fixture:trunk'),circle:0.5};
const farBox=m.rotatedBox(0,-40,4,4,0,'fixture:far-wall');
const list=[nearWall,trunkFake,farBox];
dbg.update(0,mover.x,mover.y,mover.z,0,0.5,0,()=>list);
assert(dbg.hits.includes('fixture:hit-wall')&&dbg.hits.includes('fixture:trunk'),'overlay hits name the touching shapes');
assert(!dbg.hits.includes('fixture:far-wall'),'overlay does not hit distant shapes');
// The input array is the caller's; the overlay must not reorder it.
assert.deepEqual(list.map(c=>c.sourceId),['fixture:hit-wall','fixture:trunk','fixture:far-wall'],'overlay leaves collider order untouched');
// 5 Hz gate: inside the window a rebuilt scene changes nothing.
dbg.update(0.1,mover.x,mover.y,mover.z+100,0,0.5,0,()=>list);
assert.equal(dbg.hits.length,2,'overlay holds its result between rebuilds (5 Hz)');
dbg.update(0.25,mover.x,mover.y,mover.z+100,0,0.5,0,()=>list);
assert.equal(dbg.hits.length,0,'overlay refreshes after the 5 Hz window');
// Circles are drawn as 12-gons (24 vertices) at their true radius, not boxes.
dbg.update(1,mover.x,mover.y,mover.z,0,0.5,0,()=>[trunkFake]);
const drawn=scene.children[0].geometry;
assert.equal(drawn.drawRange.count,24,'circle collider outline has 12 edges');
const p0=[drawn.attributes.position.getX(0),drawn.attributes.position.getZ(0)];
assert(Math.abs(Math.hypot(p0[0]-0.8,p0[1]-0.2)-0.5)<1e-6,'circle outline sits at the collider radius');
// 128-obstacle cap: 300 colliders draw 128*24 vertices, and hits cap at 128.
const many=Array.from({length:300},(_,i)=>({...m.rotatedBox(0.05*(i%9)-0.2,-0.05*(i%9)+0.1,0.8,0.4,0,`fixture:many:${i}`),circle:0.5}));
dbg.update(2,mover.x,mover.y,mover.z,0,0.5,0,()=>many);
assert.equal(scene.children[0].geometry.drawRange.count,128*24,'overlay draws at most 128 obstacles');
assert.equal(dbg.hits.length,128,'overlay hit list stays bounded');
dbg.setVisible(false);
assert.equal(dbg.hits.length,0,'hiding the overlay clears stale hits');
dbg.dispose();
assert.equal(scene.children.length,0,'overlay disposes cleanly');

const report={physicsPassages:passes,enclosingBoxMutationsDetected:mutations,trunkPhysics:{species:fattest.species,variant:fattest.variant,reach:fattest.reach,cases:trunkTests},npcProbeCases:npcCases,overlay:'hits/order/5Hz gate/12-gon/128-cap/visibility/dispose verified',dt:1/120,modes:['car','road','mtb','walker'],directions:['forward','reverse'],angles:[0,Math.PI/3,Math.PI/2],neighbour};
await writeFile('artifacts/world-collisions/regressions.json',JSON.stringify(report,null,2)+'\n');
console.log(`Physics: ${passes} free-corner + solid-wall runs; ${mutations} old-box mutations rejected; final dimensions, instance yaw, height and neighbour roads verified.`);
console.log(`Trunks: ${trunkTests} mover cases (stop, corner-wedge mutant, inside-escape) on a ${fattest.reach.toFixed(3)} m ${fattest.species} trunk; NPC probe: ${npcCases.length} fixtures; overlay: ${report.overlay}.`);
