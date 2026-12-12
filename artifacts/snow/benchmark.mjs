// Feed Vite the original source for changed modules as in ../next-gen/repeat.mjs.
// Every drive uses the same shot tool and 120-frame Odcinki benchmark.
import { createServer } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = 'artifacts/snow';
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trimEnd();
const base = '305e467';
const changed = git('diff','--name-only','--diff-filter=M',base,'--','src').split('\n');
const old = new Map(changed.map(f => [resolve(f),git('show',base+':'+f)]));
const temp = mkdtempSync(join(tmpdir(),'vv-snow-'));
const repeat = process.argv.includes('--repeat');
const results = repeat ? JSON.parse(readFileSync(dir+'/results.json')).slice(0,6) : [];
const order = ['before','after','snow'];
const schedule = repeat ? [...order.slice().reverse(), ...order] : order;
for (const tier of ['desktop','mobile']) {
  for (const version of schedule) {
    const server = await createServer({
      logLevel:'error', server:{port:5392,hmr:false},
      plugins:[{name:'original-modules',enforce:'pre',load(id){ if(version==='before') return old.get(id); }}]
    });
    try {
      await server.listen();
      const scenes = version === 'snow' ? 'drive-snow' : 'drive';
      const args = ['run','shot','--',temp,'--url',server.resolvedUrls.local[0],'--scenes',dir+'/'+scenes+'.json',
        '--eval','@artifacts/next-gen/bench.js','--state','--hitches'];
      if(tier==='mobile') args.push('--mobile','--cpu','4');
      const log = await new Promise((resolve,reject) => {
        const child = spawn('npm',args,{stdio:['ignore','ignore','pipe']});
        let text = '';
        child.stderr.on('data',d=>text+=d);
        child.on('error',reject);
        child.on('close',code => code || text.includes('problem(s)') ? reject(Error(text)) : resolve(text));
      });
      const boot = Number(log.match(/Boot ms (\d+)/)[1]);
      const {eval: sample,hitches:h} = JSON.parse(readFileSync(join(temp,'drive.json')));
      const row = {tier,version,boot,...sample,hitches:h.hitches,causes:h.byCause};
      console.log(row);
      results.push(row);
      writeFileSync(dir+'/results.json',JSON.stringify(results,null,2)+'\n');
    } finally {await server.close();}
  }
}
