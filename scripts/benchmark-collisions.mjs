import {performance} from 'node:perf_hooks';
import {writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {loadWorld} from './world-test-support.mjs';
const m=await loadWorld();
const built=m.buildZarzeczeBuildings(m.OSM_BUILDINGS,m.ROADS,m.LANDMARKS);
const boxes=built.colliders.filter(c=>c.oriented);
let checksum=0;
function oldContact(x,z,r,b) {const dx=x-Math.max(b.minX,Math.min(b.maxX,x)),dz=z-Math.max(b.minZ,Math.min(b.maxZ,z));return dx*dx+dz*dz<r*r;}
function bench(contact) {
  const runs=[];
  for(let trial=0;trial<7;trial++) {
    const start=performance.now();
    for(let i=0;i<200000;i++) {
      const b=boxes[i%boxes.length],x=(b.minX+b.maxX)/2+Math.sin(i*.731)*24,z=(b.minZ+b.maxZ)/2+Math.cos(i*.29)*24;
      if(contact(x,z,.92,b))checksum++;
    }
    if(trial>1)runs.push(performance.now()-start);
  }
  return runs.sort((a,b)=>a-b)[2];
}
const oldMs=bench(oldContact),exactMs=bench(m.circleBoxContact);
const source=await readFile('src/world/collisionRoads.json');
const report={environment:`Node ${process.version} ${process.platform}/${process.arch}`,callsPerTrial:200000,measuredTrials:5,oldAabbMedianMs:+oldMs.toFixed(3),exactObbMedianMs:+exactMs.toFixed(3),checksum,roadIndexBytes:source.length,roadIndexGzipBytes:gzipSync(source).length,note:'CPU microbenchmark on identical probes, not browser frame time or FPS. NPC scenery query is capped at 5 Hz per actor.'};
await writeFile('artifacts/world-collisions/cost.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
