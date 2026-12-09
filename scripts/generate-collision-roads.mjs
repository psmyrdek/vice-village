import { readFile, readdir, writeFile } from 'node:fs/promises';
const entries = new Map();
for (const file of (await readdir('public/chunks')).filter(f => /^c_-?\d+_-?\d+\.json$/.test(f)).sort()) {
  const data = JSON.parse(await readFile(`public/chunks/${file}`, 'utf8'));
  for (const r of data.roads) {
    if(r.points.length<2)continue;
    const id = `${r.id}:${r.points[0]}:${r.points.at(-1)}`;
    entries.set(id, {id:r.id,width:r.width,points:r.points});
  }
}
const text = JSON.stringify([...entries.values()].sort((a,b)=>a.id.localeCompare(b.id)))+'\n';
const target='src/world/collisionRoads.json';
if (process.argv.includes('--check')) {
  if (await readFile(target,'utf8') !== text) throw Error('Road index stale: node scripts/generate-collision-roads.mjs');
} else await writeFile(target,text);
console.log(`Collision road index: ${entries.size} polylines`);
