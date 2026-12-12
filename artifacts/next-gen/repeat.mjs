// Feed the original source for changed modules directly to Vite without a second checkout.
// All browser work stays in the project's npm run shot.
import { createServer } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const refined = process.argv.includes('--daylight-final');
const daylight = refined || process.argv.includes('--daylight');
const control = process.argv.includes('--control');
const pairs = control || process.argv.includes('--pairs');
const base = daylight ? '6c228e3' : pairs && !control ? 'd0fe1ab' : '2b5d990';
const dir = 'artifacts/next-gen';
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trimEnd();
const changed = git('diff','--name-only','--diff-filter=M',base,'--','src').split('\n');
const old = new Map(changed.map(f=>[resolve(f),git('show',base+':'+f)]));
const temp = mkdtempSync(join(tmpdir(),'vv-pairs-'));
const data = [];
const light = process.argv.includes('--light');
const final = light || process.argv.includes('--final');
const schedule = refined ? ['refined','refined','refined']
  : daylight ? ['after','before','before','after']
  : control ? ['before','light','light','before','before','light'] : pairs ? ['before','light','before','light','before','light'] : final ? ['final','final','final'] : ['before','after','after','before'];
for(const tier of ['desktop','mobile']) {
  for(const [i,version] of schedule.entries()) {
    const server = await createServer({
      logLevel:'error', server:{port:5390,hmr:false},
      plugins:[{name:'original-modules',enforce:'pre',load(id){ if(version==='before') return old.get(id); }}]
    });
    try {
      await server.listen();
      const out = refined && i === 0 ? 'artifacts/daylight/refined-bench-'+tier
        : !pairs && final && i === 0 ? dir+(light ? '/light/bench-' : '/final-')+tier : temp;
      const args = ['run','shot','--',out,'--url',server.resolvedUrls.local[0],'--scenes',dir+'/scenes.json','--eval','@'+dir+'/bench.js','--state','--hitches'];
      if(tier==='mobile') args.push('--mobile','--cpu','4');
      const child = spawn('npm',args,{stdio:['ignore','ignore','pipe']});
      let log = '';
      child.stderr.on('data',d=>log+=d);
      const code = await new Promise(resolve=>child.on('close',resolve));
      if(code || /problem\(s\)/.test(log)) throw Error(log);
      const boot = Number(log.match(/Boot ms (\d+)/)[1]);
      const row = {tier,version: light && !pairs ? 'light' : version,boot};
      for(const scene of ['drive','village','map']){
        const {eval: sample,hitches:h} = JSON.parse(readFileSync(join(out,scene+'.json')));
        row[scene] = {...sample,hitches:h.hitches,causes:Object.keys(h.byCause)};
      }
      console.log(JSON.stringify(row));
      data.push(row);
      const file = refined ? 'artifacts/daylight/refined.json'
        : daylight ? 'artifacts/daylight/repeats.json' : dir+(control ? '/light/control.json' : pairs ? '/light/pairs.json' : light ? '/light/measurements.json' : final ? '/final.json' : '/repeats.json');
      writeFileSync(file,JSON.stringify(data,null,2)+'\n');
    } finally {await server.close();}
  }
}
