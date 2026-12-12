import { readFileSync, writeFileSync } from 'node:fs';
const path = f => new URL(f, import.meta.url);
const read = f => readFileSync(path(f), 'utf8');
const scenes = ['village', 'map', 'drive'];
const refined = process.argv.includes('--refined');
const summary = {};
const all = JSON.parse(read('repeats.json'));
for (const tier of ['desktop','mobile']) {
  const values = {};
  for (const version of ['before','after']) {
    const row = { tier, version, boot: Number(read(version+'-'+tier+'.log').match(/Boot ms (\d+)/)[1]) };
    for (const name of scenes) {
      const {eval: sample, hitches} = JSON.parse(read(version+'-bench-'+tier+'/'+name+'.json'));
      row[name] = {...sample, hitches:hitches.hitches, causes:Object.keys(hitches.byCause)};
    }
    const trials = refined && version === 'after' ? JSON.parse(read('refined.json')).filter(r=>r.tier===tier) : [row,...all.filter(r=>r.version===version && r.tier===tier)];
    if (trials.length !== 3) throw Error('Expected three runs per tier and version');
    const median = fn => trials.map(fn).sort((a,b)=>a-b)[1];
    const data = {boot:median(r=>r.boot)};
    for(const name of scenes) {
      for (const k of ['calls','triangles','jsMs','hitches']) data[name+' '+k] = median(r=>r[name][k]);
    }
    values[version] = data;
    values[version+'DriveCauses'] = [...new Set(trials.flatMap(r=>r.drive.causes))];
  }
  for(const [k,a] of Object.entries(values.before)) {
    const b = values.after[k];
    console.log(tier,k,a,b,b>a*1.05?'OVER':'ok');
  }
  console.log(tier, values.beforeDriveCauses, values.afterDriveCauses);
  summary[tier] = values;
}
writeFileSync(path(refined?'final.json':'medians.json'), JSON.stringify(summary,null,2)+'\n');
