import { readFileSync } from 'node:fs';
const read = f=>JSON.parse(readFileSync(new URL(f+'.json',import.meta.url)));
const rows=read('repeats');
const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
for (const tier of ['desktop','mobile']) {
  const sources=['before','after'].map(version=>{
    const row={boot:read('boot-'+version)[tier]};
    for(const scene of ['drive','village','map']){
      const {eval: sample,hitches:h}=read(version+'-'+tier+'/'+scene);
      row[scene]={...sample,hitches:h.hitches,causes:Object.keys(h.byCause)};
    }
    return [row,...rows.filter(r=>r.version===version && r.tier===tier)];
  });
  if (process.argv.includes('--final')) sources[1] = read('final').filter(r=>r.tier===tier);
  if (process.argv.includes('--light')) sources[1] = read('light/measurements').filter(r=>r.tier===tier);
  if (process.argv.includes('--previous')) sources[0] = read('final').filter(r=>r.tier===tier);
  if (process.argv.includes('--pairs') || process.argv.includes('--control')) {
    const trials = read(process.argv.includes('--control') ? 'light/control' : 'light/pairs').filter(r=>r.tier===tier);
    sources[0] = trials.filter(r=>r.version==='before');
    sources[1] = trials.filter(r=>r.version==='light');
  }
  if (!sources[1].length) continue;
  function compare(name,get){
    const [a,b]=sources.map(rs=>median(rs.map(get)));
    console.log(tier,name,a,b,b>a*1.05?'OVER':'ok');
  }
  compare('boot',r=>r.boot);
  for(const scene of ['village','map','drive']){
    for(const k of ['calls','triangles','jsMs','hitches']) compare(scene+' '+k,r=>r[scene][k]);
  }
  console.log('drive causes',sources.map(rs=>[...new Set(rs.flatMap(r=>r.drive.causes))]));
}
