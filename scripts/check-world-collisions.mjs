import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { renderedRoadAudit } from './road-solid-audit.mjs';
import assert from 'node:assert/strict';
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import * as THREE from 'three';
import { loadWorld,chunks,segments } from './world-test-support.mjs';
const baseline=process.argv.includes('--baseline');
const overrides={};
if(baseline) {
  let s=execFileSync('git',['show','1319959:src/world/BuildingBuilder.ts'],{encoding:'utf8'});
  s=s.replace('    mesh.castShadow = castShadow;', '    mesh.userData.sourceIds = items.map(b => `house:${b.x},${b.z}`);\n    if(setTransform === placeWall) mesh.userData.collisionRole="wall";\n    mesh.castShadow = castShadow;');
  overrides['BuildingBuilder.ts']=s;
}
const m=await loadWorld(overrides), all=await chunks();
const roads=[...m.ROADS,...all.flatMap(c=>segments(c.data))];
const renderedRoads=renderedRoadAudit(m,all);
const reports=[];let buildings=0,colliderCount=0,instances=0,moverClearanceChecks=0,relocatedHouses=0,maxRelocationM=0;
const car=new m.CarPhysics(),bike=new m.BikePhysics(),walker=new m.WalkerPhysics();
const movers=[{id:'car',radius:car.capsuleRadius,halfSpan:car.capsuleHalfSpan},{id:'road-bike',radius:bike.bikeRadius,halfSpan:0},{id:'mtb',radius:bike.bikeRadius,halfSpan:0},{id:'walker',radius:walker.radius,halfSpan:0}];
// Exact distance from a segment to an axis-aligned rectangle in the wall's local metre frame.
const pointSegment=(p,a,b)=>{
  const dx=b.x-a.x,dz=b.z-a.z,l=dx*dx+dz*dz;
  const t=l?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/l)):0;
  return Math.hypot(p.x-a.x-t*dx,p.z-a.z-t*dz);
};
function segmentDistance(a,b,c,d){
  const cross=(p,q,r)=>(q.x-p.x)*(r.z-p.z)-(q.z-p.z)*(r.x-p.x);
  if(cross(a,b,c)*cross(a,b,d)<=0&&cross(c,d,a)*cross(c,d,b)<=0 &&
    Math.max(Math.min(a.x,b.x),Math.min(c.x,d.x))<=Math.min(Math.max(a.x,b.x),Math.max(c.x,d.x))&&
    Math.max(Math.min(a.z,b.z),Math.min(c.z,d.z))<=Math.min(Math.max(a.z,b.z),Math.max(c.z,d.z)))return 0;
  return Math.min(pointSegment(a,c,d),pointSegment(b,c,d),pointSegment(c,a,b),pointSegment(d,a,b));
}
function rectangleRoad(corners,r){
  const a={x:r.x1,z:r.z1},b={x:r.x2,z:r.z2};
  const signs=corners.map((p,i)=>{const q=corners[(i+1)%4];return(q.x-p.x)*(a.z-p.z)-(q.z-p.z)*(a.x-p.x);});
  if(signs.every(s=>s>=0)||signs.every(s=>s<=0))return 0;
  return Math.min(...corners.map((p,i)=>segmentDistance(p,corners[(i+1)%4],a,b)));
}
function corners(c){
  if(!c.oriented)return [{x:c.minX,z:c.minZ},{x:c.maxX,z:c.minZ},{x:c.maxX,z:c.maxZ},{x:c.minX,z:c.maxZ}];
  const o=c.oriented;
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,z])=>({x:o.x+x*o.halfW*o.cos+z*o.halfD*o.sin,z:o.z-x*o.halfW*o.sin+z*o.halfD*o.cos}));
}
function audit(group,colliders,chunk){
  group.updateMatrixWorld(true);
  const walls=new Map();
  group.traverse(mesh=>{
    if(!mesh.isInstancedMesh||mesh.userData.collisionRole!=='wall')return;
    instances+=mesh.count;
    mesh.geometry.computeBoundingBox();const bounds=mesh.geometry.boundingBox;
    for(let i=0;i<mesh.count;i++) {
      const local=new THREE.Matrix4();mesh.getMatrixAt(i,local);
      const matrix=mesh.matrixWorld.clone().multiply(local),inverse=matrix.clone().invert();
      const scale=new THREE.Vector3().setFromMatrixScale(matrix);
      const centre=new THREE.Vector3().setFromMatrixPosition(matrix);
      const points=[[bounds.min.x,bounds.min.z],[bounds.max.x,bounds.min.z],[bounds.max.x,bounds.max.z],[bounds.min.x,bounds.max.z]].map(([x,z])=>{
        const p=new THREE.Vector3(x,bounds.min.y,z).applyMatrix4(matrix);return {x:p.x,z:p.z};});
      walls.set(mesh.userData.sourceIds[i],{inverse,bounds,scale,centre,points});
    }
  });
  buildings+=walls.size;colliderCount+=colliders.length;
  for(const [id,wall] of walls){
    const c=colliders.find(c=>c.sourceId===id || (!c.sourceId&&Math.hypot((c.minX+c.maxX)/2-wall.centre.x,(c.minZ+c.maxZ)/2-wall.centre.z)<0.01));
    const add=(category,metres,road=null,severity='certain')=>reports.push({id,chunk,x:+wall.centre.x.toFixed(3),z:+wall.centre.z.toFixed(3),road,category,metres:+metres.toFixed(4),severity});
    if(!c){add('missing-wall-collider',1);continue;}
    const origin=id.slice('house:'.length).split(',').map(Number);
    const relocation=Math.hypot(wall.centre.x-origin[0],wall.centre.z-origin[1]);
    if(relocation>.001) { relocatedHouses++;maxRelocationM=Math.max(maxRelocationM,relocation); }
    const coverage=corners(c);
    for (const p of wall.points) {
      const signs=coverage.map((a,i)=>{const b=coverage[(i+1)%coverage.length];return(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x);});
      if(!signs.every(s=>s>=-1e-8)&&!signs.every(s=>s<=1e-8)) {
        const gap=Math.min(...coverage.map((a,i)=>pointSegment(p,a,coverage[(i+1)%coverage.length])));
        if(gap>.1)add('solid-outside-collider',gap);
      }
    }
    const excess=Math.max(...corners(c).map(p=>{
      const v=new THREE.Vector3(p.x,wall.centre.y,p.z).applyMatrix4(wall.inverse);
      return Math.hypot(Math.max(wall.bounds.min.x-v.x,0,v.x-wall.bounds.max.x)*wall.scale.x,
        Math.max(wall.bounds.min.z-v.z,0,v.z-wall.bounds.max.z)*wall.scale.z);
    }));
    // 10 cm covers the actual 6 cm foundation lip and Float32 instance quantisation.
    if(excess>0.1)add('collider-outside-solid',excess);
    for (const hit of renderedRoads.intersections(wall.points, c.minY ?? wall.centre.y-wall.scale.y/2-2, c.maxY ?? wall.centre.y+wall.scale.y/2)) {
      add('rendered-asphalt-overlap', hit.metres, hit.road, hit.severity);
    }
    for(const r of roads){
      if(Math.min(r.x1,r.x2)>c.maxX+20||Math.max(r.x1,r.x2)<c.minX-20||Math.min(r.z1,r.z2)>c.maxZ+20||Math.max(r.z1,r.z2)<c.minZ-20)continue;
      const solidDistance=rectangleRoad(wall.points,r);
      for(const mover of movers) {
        moverClearanceChecks++;
        // Interior straight-road sweep: front/rear centres together cover the segment.
        // Junction steering and dead-end overrun require the separate physics fixtures.
        if(solidDistance < mover.radius-.1)add(`mover-clearance:${mover.id}`,mover.radius-solidDistance,r.id,'review');
      }
      const gap=solidDistance-r.width/2;
      if(gap >= -0.1)continue;
      const roadY=m.getBridgeDeckHeight(wall.centre.x,wall.centre.z)??m.getTerrainHeight(wall.centre.x,wall.centre.z);
      const wallBottom=wall.centre.y-wall.scale.y/2;
      const separated=roadY+1.8<wallBottom || roadY>wallBottom+wall.scale.y+0.5;
      add(separated?'road-height-separation':'solid-on-carriageway',-gap,r.id,separated?'review':'certain');
    }
  }
  for(const c of colliders.filter(c=>c.sourceId?.startsWith('house:')))assert(walls.has(c.sourceId),`orphan ${chunk}/${c.sourceId}`);
}
const core=m.buildZarzeczeBuildings(m.OSM_BUILDINGS,m.ROADS,m.LANDMARKS);
audit(core.group,core.colliders,'core');
for(const {file,data} of all){const b=m.buildStreamedHouses(data.buildings,segments(data));audit(b.group,b.colliders,file.slice(2,-5));}
reports.sort((a,b)=>a.chunk.localeCompare(b.chunk)||a.id.localeCompare(b.id)||a.category.localeCompare(b.category)||String(a.road).localeCompare(String(b.road)));
const certain=reports.filter(r=>r.severity==='certain').length,review=reports.length-certain;
const report={scope:'Procedural house walls/foundations: core and all content chunk files. Landmarks covered by plaza regression; other props are not certified.',asphaltTriangles:renderedRoads.triangles,chunks:all.length,buildings,instances,colliders:colliderCount,movers,moverClearanceChecks,relocatedHouses,maxRelocationM:+maxRelocationM.toFixed(3),certain,review,reports};
await mkdir('artifacts/world-collisions',{recursive:true});
if(baseline) {
  await writeFile('artifacts/world-collisions/before.json.gz',gzipSync(JSON.stringify(report,null,2)+'\n'));
  const categories=reports.reduce((out,r)=>(out[r.category]=(out[r.category]??0)+1,out),{});
  await writeFile('artifacts/world-collisions/before-summary.json',JSON.stringify({...report,categories,reports:reports.slice(0,8)},null,2)+'\n');
} else await writeFile('artifacts/world-collisions/audit.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,reports:reports.slice(0,8)},null,2));
if(!baseline)assert.equal(certain,0,'certain world collision failures; see artifacts/world-collisions/audit.json');
export { rectangleRoad, corners };
