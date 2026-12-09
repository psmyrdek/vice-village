import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const context = new Proxy({}, {get(_t,k) {
  if(k==='measureText') return ()=>({width:100});
  if(k==='createLinearGradient'||k==='createRadialGradient') return ()=>({addColorStop(){}});
  return ()=>{};
},set(){return true;}});
globalThis.document = {createElement:()=>({width:512,height:512,getContext:()=>context})};
export async function loadWorld(overrides={}) {
  const result=await build({stdin:{contents:`
    export * from './mapData';
    export * from './BuildingBuilder';
    export * from './TreeBuilder';
    export * from './WorldStreamer';
    export * from './CollisionGeometry';
    export { CollisionDebug } from './CollisionDebug';
    export { sceneryBlockedAhead } from './TrafficSystem';
    export { buildRoadSurface } from './RoadBuilder';
    export * from './BuildingRoadClearance';
    export * from '../vehicle/CarPhysics';
    export * from '../vehicle/BikePhysics';
    export * from '../vehicle/WalkerPhysics';`,
    resolveDir:fileURLToPath(new URL('../src/world/',import.meta.url)),loader:'ts'},
    plugins:[{name:'source-overrides',setup(b){b.onLoad({filter:/\.ts$/},async args=>{
      const name=args.path.split('/').pop();
      if(!overrides[name]) return;
      return {contents:overrides[name],loader:'ts'};
    });}}],bundle:true,write:false,format:'esm',platform:'node',external:['three','three/*']});
  const compiled=result.outputFiles[0].text.replace(/from "(three[^"]*)"/g,(_m,name)=>`from ${JSON.stringify(import.meta.resolve(name))}`);
  return import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
}
export async function chunks() {
  const {readdir}=await import('node:fs/promises');
  const files=(await readdir('public/chunks')).filter(f=>/^c_-?\d+_-?\d+\.json$/.test(f)).sort();
  return Promise.all(files.map(async file=>({file,data:JSON.parse(await readFile(`public/chunks/${file}`,'utf8'))})));
}
export function segments(data) {
  return data.roads.flatMap(r=>r.points.slice(1).map(([x2,z2],i)=>({id:`${r.id}:${r.points[i]}:${x2},${z2}`,name:r.name,
    x1:r.points[i][0],z1:r.points[i][1],x2,z2,width:r.width,isMain:r.isMain})));
}
