// args: out.ppm x0,x1,z0,z1,cell trails.json
const [X0,X1,Z0,Z1,C]=process.argv[3].split(',').map(Number);
const W=Math.round((X1-X0)/C),Hh=Math.round((Z1-Z0)/C);
const H=new Float32Array(W*Hh);for(let r=0;r<Hh;r++)for(let c=0;c<W;c++)H[r*W+c]=M.getTerrainHeight(X0+c*C,Z0+r*C);
const img=Buffer.alloc(W*Hh*3);
for(let r=1;r<Hh-1;r++)for(let c=1;c<W-1;c++){const i=r*W+c;const dx=(H[i+1]-H[i-1])/(2*C),dz=(H[i+W]-H[i-W])/(2*C);
 const shade=Math.max(0.35,Math.min(1.25,0.85+(-dx-dz)*0.9));
 const t=Math.max(0,Math.min(1,(H[i]-110)/220));
 let col=[90+120*t,140+80*t,80+90*t].map(v=>v*shade);
 const k10=Math.floor(H[i]/10)!==Math.floor(H[i+1]/10)||Math.floor(H[i]/10)!==Math.floor(H[i+W]/10);
 const k50=Math.floor(H[i]/50)!==Math.floor(H[i+1]/50)||Math.floor(H[i]/50)!==Math.floor(H[i+W]/50);
 if(k50)col=[60,40,20];else if(k10)col=col.map(v=>v*0.75);
 const x=X0+c*C,z=Z0+r*C; if(Math.abs(x%100)<C/2||Math.abs(z%100)<C/2)col=col.map(v=>Math.min(255,v+35));
 img.set(col.map(v=>Math.max(0,Math.min(255,v))),i*3);}
const set=(x,z,rgb,rad=0)=>{const c0=Math.round((x-X0)/C),r0=Math.round((z-Z0)/C);for(let a=-rad;a<=rad;a++)for(let b=-rad;b<=rad;b++){const c=c0+a,r=r0+b;if(c>=0&&r>=0&&c<W&&r<Hh)img.set(rgb,(r*W+c)*3);}};
const line=(P,rgb,rad)=>{for(let k=1;k<P.length;k++){const L=Math.hypot(P[k][0]-P[k-1][0],P[k][1]-P[k-1][1]);for(let u=0;u<L;u+=C/2)set(P[k-1][0]+(P[k][0]-P[k-1][0])*u/L,P[k-1][1]+(P[k][1]-P[k-1][1])*u/L,rgb,rad);}};
line(M.PRZEGIBEK_ROUTE,[70,70,70],2);
for(const f of ['c_-5_-11.json','c_-4_-11.json','c_-3_-11.json','c_-4_-12.json','c_-5_-12.json','c_-3_-12.json','c_-4_-10.json','c_-3_-10.json']){let d;try{d=JSON.parse(readFileSync('public/chunks/'+f,'utf8'))}catch{continue}for(const b of d.buildings??[])set(b.x,b.z,[160,30,30],Math.max(1,Math.round(Math.hypot(b.w,b.d)/2/C)));}
const cl={listonosz:[230,40,40],szus:[10,10,10],agrafki:[150,0,200],maslo:[30,90,255]};
if(process.argv[4]){const T=JSON.parse(readFileSync(process.argv[4],'utf8'));for(const t of T.trails){line(t.points,cl[t.id]??[255,255,0],1);
 for(const f of t.features){const k=Math.max(0,Math.min(t.points.length-1,Math.round((f.s??f.s0)/2)));const[x,z]=t.points[k];set(x,z,f.kind==='berm'?[255,150,0]:f.kind==='table'?[255,255,0]:[0,255,255],2);}}}
writeFileSync(process.argv[2],Buffer.concat([Buffer.from(`P6 ${W} ${Hh} 255\n`),img]));
