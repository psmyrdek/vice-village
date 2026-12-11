import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const outfile = join(mkdtempSync(join(tmpdir(), 'vv-check-')), 'tests.mjs');
await build({
  stdin: { contents: `
    import './scripts/terrain-data-node.mjs';
    import "./artifacts/next-gen/browser-stub.js";
    export * from './src/world/Loops.ts';
    export * from './src/world/Runs.ts';
    export * from './src/world/Achievements.ts';
    export * from './src/save/ProgressStore.ts';
  `, resolveDir: process.cwd() },
  bundle:true, platform:'node', format:'esm', outfile, loader:{'.png':'empty'}
});
globalThis.__VV_ROOT = process.cwd();
const { AchievementTracker, ProgressStore, CAR_PAINTS, LoopRace, LOOPS, dailyCup, progress, RunTracker, RUN_SITES, mergeDocs } = await import(outfile);
const race = new LoopRace();
for (const loop of LOOPS) {
  race.start(loop);
  const [a,b,c] = loop.stops;
  const visit = (p, drowned=false) => race.update(1,p.x,p.z,drowned);
  assert(!visit(b));
  assert(visit(a));
  assert(!visit(c));
  assert(!visit(b,true));
  assert(visit(b));
  assert(visit(c));
  assert(visit(a));
  assert(!race.active && race.record);
  assert.equal(progress.doc.loops[loop.id],5);
  race.start(loop);
  visit(a);
  race.start(null);
  assert(!visit(b));
}
console.log(LOOPS.length,'loops passed');

const tracker = new RunTracker();
function drive(site, step) {
  const {run, gx, gz} = site;
  const tick = (dt,x,z,speed=20) => tracker.update(dt,x,z,speed,run.mover,true,false);
  tick(6,gx,gz,0);
  assert.equal(tracker.currentPhase,'running',run.id);
  const point={x:0,z:0};
  let first = '';
  for(let s=1; s<=Math.ceil(run.route.length) && tracker.currentPhase==='running'; s++){
    run.route.pointAt(s,point);
    tick(step,point.x,point.z);
    if(!first && tracker.nextCheckpoint) first=tracker.splitLabel;
  }
  assert.equal(tracker.currentPhase,'idle');
  return first;
}
for(const site of RUN_SITES){
  const {id,route} = site.run;
  const step = site.run.medals[1]/route.length;
  assert.match(drive(site,step),/^1\//);
  const old = structuredClone(progress.doc);
  assert.match(drive(site,step*1.1),/^\+/);
  assert.match(drive(site,step*0.8),/^−/);
  const saved = mergeDocs(old,progress.doc);
  assert.deepEqual(saved.runs.splits[id],progress.doc.runs.splits[id]);
  assert.equal(saved.runs.splits[id].length,route.checkpoints.length-1);
  assert.equal(tracker.medalOf(id),'gold');
}
console.log(RUN_SITES.length,'record, slower and faster runs passed');

assert.equal(dailyCup().points,9);
assert.equal(progress.stat('max.cupMedals'),3);
const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate()+1);
assert.equal(dailyCup(tomorrow).points,0);
for(let day=1;day<=28;day++) {
  const { legs } = dailyCup(new Date(2026,1,day));
  assert.equal(new Set(legs.map(l=>l.site.run.mover)).size,3);
}
console.log('Daily medals, rotation and rollover passed');

const achievements = new AchievementTracker({foundPlaces:()=>0,medalOf:id=>tracker.medalOf(id)});
achievements.check(false);
for(const id of ['cup','loops']){
  assert(achievements.isEarned(id));
  assert(tracker.isPaintUnlocked(CAR_PAINTS.findIndex(p=>p.achievement===id)));
}
progress.flush();
const reopened = new ProgressStore();
for(const k of ['cup','loops','runs','achievements']) assert.deepEqual(reopened.doc[k],progress.doc[k]);
const legacy = new ProgressStore('legacy');
legacy.debugMerge(JSON.stringify({v:1,runs:{best:{zywiec:140},rev:{zywiec:'old'}}}));
assert.deepEqual(legacy.doc.runs.splits,{});
legacy.debugMerge(JSON.stringify({v:1,runs:{best:{zywiec:130},rev:{zywiec:'old'},splits:{zywiec:[100,80]}},loops:{x:-2}}));
assert.deepEqual(legacy.doc.runs.splits,{});
assert.deepEqual(legacy.doc.loops,{});
console.log('Paint unlocks, reload and malformed saves passed');
