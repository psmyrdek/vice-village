// cells reachable from the pass by never climbing (> tol per step); max "height at entry"
import { writeFileSync } from 'node:fs';
const X0=-3600,X1=-1200,Z0=-9100,Z1=-7500,C=5;
const W=(X1-X0)/C+1,Hh=(Z1-Z0)/C+1;
const H=new Float32Array(W*Hh);for(let r=0;r<Hh;r++)for(let c=0;c<W;c++)H[r*W+c]=M.getTerrainHeight(X0+c*C,Z0+r*C);
const tol=+process.argv[3]||0.0;
const best=new Float32Array(W*Hh).fill(-1e9); // highest path level reaching cell (path level = running min of heights)
const [SX,SZ]=M.PRZEGIBEK_SUMMIT; const sc=Math.round((SX-X0)/C)+5, sr=Math.round((SZ-Z0)/C);
// BFS-ish with priority on level (Dijkstra maximizing level)
const heap=[]; const push=(k,i)=>{heap.push([k,i]);let j=heap.length-1;while(j>0){const p=(j-1)>>1;if(heap[p][0]>=heap[j][0])break;[heap[p],heap[j]]=[heap[j],heap[p]];j=p;}};
const pop=()=>{const t=heap[0];const l=heap.pop();if(heap.length){heap[0]=l;let j=0;for(;;){const a=2*j+1,b=a+1;let m=j;if(a<heap.length&&heap[a][0]>heap[m][0])m=a;if(b<heap.length&&heap[b][0]>heap[m][0])m=b;if(m===j)break;[heap[m],heap[j]]=[heap[j],heap[m]];j=m;}}return t;};
const s0=sr*W+sc; best[s0]=H[s0]; push(H[s0],s0);
while(heap.length){const [lv,i]=pop(); if(lv<best[i])continue; const c=i%W,r=(i/W)|0;
 for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){const nc=c+dc,nr=r+dr;if(nc<0||nr<0||nc>=W||nr>=Hh)continue;const n=nr*W+nc;
  if(H[n]>lv+tol)continue; const nl=Math.min(lv,H[n]); if(nl>best[n]){best[n]=nl;push(nl,n);}}}
let cnt=0;const img=Buffer.alloc(W*Hh*3);
for(let i=0;i<W*Hh;i++){const reach=best[i]>-1e8; if(reach)cnt++; const t=(H[i]-80)/260; const v=Math.max(0,Math.min(255,t*255));
 img[i*3]=reach?v:v*0.25; img[i*3+1]=reach?255-v*0.5:v*0.25; img[i*3+2]=reach?60:v*0.25;
 const c=i%W,r=(i/W)|0; if(c>0&&r>0&&(Math.floor(H[i]/20)!==Math.floor(H[i-1]/20)||Math.floor(H[i]/20)!==Math.floor(H[i-W]/20))){img[i*3]*=0.5;img[i*3+1]*=0.5;img[i*3+2]*=0.5;}
 if(((X0+c*C)%500===0)||((Z0+r*C)%500===0)){img[i*3]=255;img[i*3+1]=255;img[i*3+2]=255;}}
const R=M.PRZEGIBEK_ROUTE;for(let k=1;k<R.length;k++){const L=Math.hypot(R[k][0]-R[k-1][0],R[k][1]-R[k-1][1]);for(let u=0;u<L;u+=2){const x=R[k-1][0]+(R[k][0]-R[k-1][0])*u/L,z=R[k-1][1]+(R[k][1]-R[k-1][1])*u/L;const c=Math.round((x-X0)/C),r=Math.round((z-Z0)/C);if(c>=0&&r>=0&&c<W&&r<Hh){img.set([255,0,255],(r*W+c)*3);}}}
writeFileSync(process.argv[2],Buffer.concat([Buffer.from(`P6 ${W} ${Hh} 255\n`),img]));
console.log('reachable',cnt,'of',W*Hh, 'start h',H[s0]);
