const [X0,X1,Z0,Z1,C]=(process.argv[3]||'-3350,-2250,-9050,-8000,2').split(',').map(Number);
const W=Math.round((X1-X0)/C),Hh=Math.round((Z1-Z0)/C);
const H=new Float32Array(W*Hh);for(let r=0;r<Hh;r++)for(let c=0;c<W;c++)H[r*W+c]=M.getTerrainHeight(X0+c*C,Z0+r*C);
const img=Buffer.alloc(W*Hh*3);
for(let r=1;r<Hh-1;r++)for(let c=1;c<W-1;c++){const i=r*W+c;const dx=(H[i+1]-H[i-1])/(2*C),dz=(H[i+W]-H[i-W])/(2*C);const sl=Math.hypot(dx,dz);
 const shade=Math.max(0.3,Math.min(1.2,0.8+(-dx-dz)*0.8));
 // slope classes: <15 green, 15-30 yellow, 30-45 orange, >45 red
 let col= sl<0.15?[120,190,110]: sl<0.3?[200,200,100]: sl<0.45?[220,150,80]:[200,80,70];
 col=col.map(v=>v*shade);
 const k5=Math.floor(H[i]/5)!==Math.floor(H[i+1]/5)||Math.floor(H[i]/5)!==Math.floor(H[i+W]/5);
 const k25=Math.floor(H[i]/25)!==Math.floor(H[i+1]/25)||Math.floor(H[i]/25)!==Math.floor(H[i+W]/25);
 if(k25)col=[20,20,60];else if(k5)col=col.map(v=>v*0.7);
 const x=X0+c*C,z=Z0+r*C; if(x%100===0||z%100===0)col=col.map(v=>Math.min(255,v+50));
 img.set(col.map(v=>Math.max(0,Math.min(255,v))),i*3);}
const set=(x,z,rgb)=>{const c=Math.round((x-X0)/C),r=Math.round((z-Z0)/C);if(c>=0&&r>=0&&c<W&&r<Hh)img.set(rgb,(r*W+c)*3);};
const line=(P,rgb)=>{for(let k=1;k<P.length;k++){const L=Math.hypot(P[k][0]-P[k-1][0],P[k][1]-P[k-1][1]);for(let u=0;u<L;u+=C/2)set(P[k-1][0]+(P[k][0]-P[k-1][0])*u/L,P[k-1][1]+(P[k][1]-P[k-1][1])*u/L,rgb);}};
const R=M.PRZEGIBEK_ROUTE; line(R,[255,0,255]);
for(const f of fs_list()){const d=JSON.parse(readFileSync('public/chunks/'+f,'utf8'));for(const b of d.buildings??[]){for(let a=-3;a<=3;a++)for(let q=-3;q<=3;q++)set(b.x+a,b.z+q,[0,0,0]);}}
function fs_list(){return ['c_-5_-11.json','c_-4_-11.json','c_-3_-11.json','c_-4_-12.json','c_-5_-12.json','c_-3_-12.json','c_-4_-10.json','c_-3_-10.json'].filter(f=>{try{readFileSync('public/chunks/'+f);return true}catch{return false}});}
if(process.argv[4]){const T=JSON.parse(readFileSync(process.argv[4],'utf8'));const cl={blue:[40,90,255],red:[255,30,30],black:[0,0,0]};for(const t of T.trails)line(t.points,cl[t.level]);}
writeFileSync(process.argv[2],Buffer.concat([Buffer.from(`P6 ${W} ${Hh} 255\n`),img]));
