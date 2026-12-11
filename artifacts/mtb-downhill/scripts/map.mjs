import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
const root = process.cwd();
const bundled = await build({ stdin: { contents: "import './scripts/terrain-data-node.mjs'; export * from './src/world/mapData.ts'; export { MTB_TRAILS } from './src/world/mtbTrails.ts'", resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
globalThis.__VV_ROOT = root;
const M = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const [X0,X1,Z0,Z1,C] = (process.argv[2]||'-3800,-400,-9300,-7000,5').split(',').map(Number);
const W=Math.round((X1-X0)/C), Hh=Math.round((Z1-Z0)/C);
const H=new Float32Array(W*Hh);
for(let r=0;r<Hh;r++)for(let c=0;c<W;c++)H[r*W+c]=M.getTerrainHeight(X0+c*C,Z0+r*C);
const img=Buffer.alloc(W*Hh*3);
let mn=Infinity,mx=-Infinity;for(const v of H){mn=Math.min(mn,v);mx=Math.max(mx,v);}
for(let r=1;r<Hh-1;r++)for(let c=1;c<W-1;c++){const i=r*W+c;const dx=(H[i+1]-H[i-1])/(2*C),dz=(H[i+W]-H[i-W])/(2*C);
 const sl=Math.hypot(dx,dz); const shade=Math.max(0,Math.min(1,0.6+(-dx*0.7-dz*0.7)*1.2));
 const t=(H[i]-mn)/(mx-mn); const band=Math.floor(H[i]/50)%2; let R=60+190*t+(band?15:0),G=110+120*(1-Math.abs(t-0.5)*2)+(band?15:0),B=200-180*t;
 // slope colour: >35% red tint
 if(sl>0.35){R+=60;G-=40;}
 R*=shade;G*=shade;B*=shade;
 if(Math.floor(H[i]/10)!==Math.floor(H[i+1]/10)||Math.floor(H[i]/10)!==Math.floor(H[i+W]/10)){const m=Math.floor(H[i]/50)!==Math.floor(H[i+1]/50)||Math.floor(H[i]/50)!==Math.floor(H[i+W]/50);R*=m?0.4:0.75;G*=m?0.4:0.75;B*=m?0.4:0.75;}
 img[i*3]=Math.max(0,Math.min(255,R));img[i*3+1]=Math.max(0,Math.min(255,G));img[i*3+2]=Math.max(0,Math.min(255,B));}
const set=(x,z,rgb,s=1)=>{const c=Math.round((x-X0)/C),r=Math.round((z-Z0)/C);for(let a=-s+1;a<s;a++)for(let b=-s+1;b<s;b++){const cc=c+a,rr=r+b;if(cc<0||rr<0||cc>=W||rr>=Hh)continue;const i=rr*W+cc;img.set(rgb,i*3);}};
const line=(pts,rgb,s)=>{for(let i=1;i<pts.length;i++){const L=Math.hypot(pts[i][0]-pts[i-1][0],pts[i][1]-pts[i-1][1]);for(let u=0;u<=L;u+=C/2)set(pts[i-1][0]+(pts[i][0]-pts[i-1][0])*u/L,pts[i-1][1]+(pts[i][1]-pts[i-1][1])*u/L,rgb,s);}};
line(M.PRZEGIBEK_ROUTE,[60,60,60],2);
const idx=JSON.parse(readFileSync('src/world/basinRoadIndex.json','utf8'));
// buildings from chunks
import { readdirSync } from 'node:fs';
for(const f of readdirSync('public/chunks')){if(!f.startsWith('c_'))continue;const d=JSON.parse(readFileSync('public/chunks/'+f,'utf8'));for(const b of d.buildings??[]){if(b.x<X0||b.x>X1||b.z<Z0||b.z>Z1)continue;set(b.x,b.z,[200,40,200],2);} for(const rd of d.roads??[]){const p=rd.points??rd.pts; if(p) line(p,[110,110,110],1);} }
const cols={blue:[40,90,255],red:[255,40,40],black:[0,0,0],green:[40,200,40]};
if(!process.argv.includes('--notrails'))for(const t of M.MTB_TRAILS){const pts=[];for(let i=0;i<t.xs.length;i++)pts.push([t.xs[i],t.zs[i]]);line(pts,cols[t.level],1);}
// grid labels every 500 m
for(let x=Math.ceil(X0/500)*500;x<X1;x+=500)for(let z=Z0;z<Z1;z+=C)set(x,z,[255,255,255],1);
for(let z=Math.ceil(Z0/500)*500;z<Z1;z+=500)for(let x=X0;x<X1;x+=C)set(x,z,[255,255,255],1);
writeFileSync(process.argv[3]||'/tmp/x.ppm',Buffer.concat([Buffer.from(`P6 ${W} ${Hh} 255\n`),img]));
console.log('min',mn.toFixed(0),'max',mx.toFixed(0),W,Hh);
