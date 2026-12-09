import assert from 'node:assert/strict';
import * as THREE from 'three';
import {loadWorld,chunks} from './world-test-support.mjs';
const requests=[];
globalThis.fetch=(url,options)=>new Promise(resolve=>requests.push({url,signal:options.signal,resolve}));
const m=await loadWorld(),all=await chunks();
// Spy every geometry release: shared kit geometry must never be disposed by
// an unloading (or half-built) chunk, owned geometry must be.
const realDispose=THREE.BufferGeometry.prototype.dispose;
const disposedGeometries=new Set();
THREE.BufferGeometry.prototype.dispose=function(){disposedGeometries.add(this);return realDispose.apply(this,arguments);};
const sample=all.find(c=>c.data.buildings.length&&c.data.roads.length).data;
const key=`${sample.cx}_${sample.cz}`;
// Use real fetch/mount/unload methods. Terrain mesh work is independent of content lifecycle.
const ws=Object.create(m.WorldStreamer.prototype);
Object.assign(ws,{group:new THREE.Group(),contentGroup:new THREE.Group(),terrainGroup:new THREE.Group(),terrainTiles:new Map(),loadedChunks:new Map(),pendingChunks:new Map(),disposed:false,lastPlayerCx:sample.cx,lastPlayerCz:sample.cz});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const deliver=async req=>{req.resolve({ok:true,json:async()=>sample});await settle();};
const permanentRoads=[...m.getStreamedRoadSegments()].reduce((n,r)=>n+r.length,0);
ws.fetchAndMountChunk(key,sample.cx,sample.cz);
await deliver(requests.at(-1));
assert.equal(ws.loadedChunks.size,1);
const first=ws.loadedChunks.get(key),ids=first.colliders.map(c=>c.sourceId);
assert.equal(new Set(ids).size,ids.length);
// The house kit's geometries are shared across every chunk; collect them.
const kitGeometries=new Set();
first.group.traverse(o=>{if(o.isMesh&&o.geometry.userData.shared)kitGeometries.add(o.geometry);});
assert(kitGeometries.size>0,'shared house kit geometries exist to protect');
const roadCount=()=>[...m.getStreamedRoadSegments()].reduce((n,r)=>n+r.length,0);
const initialRoads=roadCount();assert(initialRoads>permanentRoads);
ws.lastPlayerCx=100;ws.lastPlayerCz=100;ws.updateContentChunks(100,100);
assert.equal(ws.loadedChunks.size,0);assert.equal(ws.contentGroup.children.length,0);assert.equal(roadCount(),permanentRoads);
assert.equal(ws.getStreamedColliders(sample.cx*800,sample.cz*800).length,0);
ws.lastPlayerCx=sample.cx;ws.lastPlayerCz=sample.cz;ws.fetchAndMountChunk(key,sample.cx,sample.cz);
await deliver(requests.at(-1));
assert.deepEqual(ws.loadedChunks.get(key).colliders.map(c=>c.sourceId),ids);
assert.equal(ws.contentGroup.children.length,1);assert.equal(roadCount(),initialRoads);
ws.lastPlayerCx=100;ws.lastPlayerCz=100;ws.updateContentChunks(100,100);
// An old response arrives after leaving and returning. It must not consume the new request.
ws.lastPlayerCx=sample.cx;ws.lastPlayerCz=sample.cz;ws.fetchAndMountChunk(key,sample.cx,sample.cz);
const stale=requests.at(-1);
ws.lastPlayerCx=100;ws.lastPlayerCz=100;ws.updateContentChunks(100,100);
assert(stale.signal.aborted);
ws.lastPlayerCx=sample.cx;ws.lastPlayerCz=sample.cz;ws.fetchAndMountChunk(key,sample.cx,sample.cz);
const fresh=requests.at(-1);
await deliver(stale);assert.equal(ws.loadedChunks.size,0);assert(ws.pendingChunks.has(key));assert.equal(roadCount(),permanentRoads);
await deliver(fresh);assert.equal(ws.loadedChunks.size,1);assert.equal(ws.contentGroup.children.length,1);assert.equal(roadCount(),initialRoads);
ws.dispose();assert.equal(roadCount(),permanentRoads);assert.equal(ws.loadedChunks.size,0);
// Dispose while a fetch is outstanding must also be terminal.
const terminal=Object.create(m.WorldStreamer.prototype);
Object.assign(terminal,{group:new THREE.Group(),contentGroup:new THREE.Group(),terrainGroup:new THREE.Group(),terrainTiles:new Map(),loadedChunks:new Map(),pendingChunks:new Map(),disposed:false,lastPlayerCx:sample.cx,lastPlayerCz:sample.cz});
terminal.fetchAndMountChunk(key,sample.cx,sample.cz);const late=requests.at(-1);terminal.dispose();await deliver(late);
assert.equal(terminal.contentGroup.children.length,0);assert.equal(roadCount(),permanentRoads);

// A chunk whose builder throws halfway (null bridge entry, after road meshes
// exist) must release its owned geometries, keep the shared kit intact and
// leave the road registry and mount state exactly as they were.
const broken=Object.create(m.WorldStreamer.prototype);
Object.assign(broken,{group:new THREE.Group(),contentGroup:new THREE.Group(),terrainGroup:new THREE.Group(),terrainTiles:new Map(),loadedChunks:new Map(),pendingChunks:new Map(),disposed:false,lastPlayerCx:sample.cx,lastPlayerCz:sample.cz});
const brokenRoads=roadCount(),brokenDisposes=disposedGeometries.size;
broken.fetchAndMountChunk(key,sample.cx,sample.cz);
const brokenReq=requests.at(-1);
brokenReq.resolve({ok:true,json:async()=>({...sample,bridges:[null]})});
await settle();
assert.equal(broken.loadedChunks.size,0,'half-built chunk never mounts');
assert.equal(broken.contentGroup.children.length,0,'half-built group never enters the scene');
assert.equal(broken.pendingChunks.size,0,'failed build leaves no pending request');
assert.equal(roadCount(),brokenRoads,'road registry unchanged by a failed build');
assert.ok(disposedGeometries.size>brokenDisposes,'the half-built chunk released its owned road geometries');
assert.ok(![...kitGeometries].some(g=>disposedGeometries.has(g)),'shared kit geometry outlives unload and failed builds');
broken.dispose();

// Every streamed chunk: its trees arrive as colliders too, and building is
// deterministic. Scan all chunk files directly through the real builder.
function release(root){
  root.traverse((x)=>{
    if(x.isInstancedMesh)x.dispose();
    if(x.isMesh&&!x.geometry.userData.shared)x.geometry.dispose();
  });
}
const scanner=Object.create(m.WorldStreamer.prototype);
Object.assign(scanner,{group:new THREE.Group(),contentGroup:new THREE.Group(),terrainGroup:new THREE.Group(),terrainTiles:new Map(),loadedChunks:new Map(),pendingChunks:new Map(),disposed:false});
let treeColliders=0,treeChunks=0,detChecked=false;
for(const {file,data} of all){
  const name=file.slice(2,-5);
  const built=scanner.buildChunkScene(name,data);
  const trees=built.colliders.filter(c=>c.circle!==undefined);
  if(trees.length){
    treeChunks++;
    const tids=trees.map(c=>c.sourceId);
    assert.equal(new Set(tids).size,tids.length,`${name}: duplicate tree collider ids`);
    const x0=data.cx*800,z0=data.cz*800;
    for(const c of trees){
      assert(c.circle>0&&c.minY!==undefined&&c.minY<c.maxY,`${name}: trunk collider band`);
      const cx=(c.minX+c.maxX)/2,cz=(c.minZ+c.maxZ)/2;
      assert(cx>=x0-c.circle&&cx<=x0+800+c.circle&&cz>=z0-c.circle&&cz<=z0+800+c.circle,`${name}: trunk collider inside its chunk`);
      assert(String(c.sourceId).startsWith('tree:'),`${name}: trunk collider names its tree`);
    }
    if(!detChecked){
      detChecked=true;
      const again=scanner.buildChunkScene(name,data);
      assert.deepEqual(again.colliders.map(c=>[c.sourceId,c.circle,c.minY,c.maxY]),built.colliders.map(c=>[c.sourceId,c.circle,c.minY,c.maxY]),`${name}: streamed colliders are deterministic`);
      release(again.group);
    }
  }
  treeColliders+=trees.length;
  release(built.group);
}
assert(treeColliders>0&&treeChunks>0,'streamed chunks contribute tree colliders');
THREE.BufferGeometry.prototype.dispose=realDispose;
console.log(`Chunk ${key}: real load → unload → reload, stale response after return, cancellation and dispose verified; ${ids.length} colliders, no duplicates/orphans.`);
console.log(`Builder failure: half-built chunk disposed ${disposedGeometries.size-brokenDisposes} owned geometries, registry untouched, ${kitGeometries.size} shared kit geometries survived. Streamed trees: ${treeColliders} circle colliders across ${treeChunks} of ${all.length} chunks, deterministic rebuild.`);
