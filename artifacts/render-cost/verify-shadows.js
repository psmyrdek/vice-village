(()=>{
const {scene,renderer,THREE:T,camera}=__vv;
const lights=scene.children.filter(n=>n.isDirectionalLight&&n.castShadow);
const frusta=lights.map(n=>n.shadow.getFrustum());
const orig=frusta.map(f=>f.intersectsObject), broad=frusta.map(f=>f.intersectsBox);
const objects=frusta.map(()=>new Set());
const maps=()=>lights.map(light=>{
 const target=light.shadow.map;
 const pixels=new Uint8Array(target.width*target.height*4);
 renderer.readRenderTargetPixels(target,0,0,target.width,target.height,pixels);
 return pixels;
});
const draw=(bypass)=>{
 frusta.forEach((f,i)=>{
   let boxNum=0;
   f.intersectsBox=function(box){return (bypass && ++boxNum>1)||broad[i].call(this, box)};
   f.intersectsObject=function(o){objects[i].add(o);boxNum=0;return orig[i](o)};
   lights[i].shadow.needsUpdate=true;
 });
 renderer.info.reset();
 renderer.render(scene,camera);
 return {calls:renderer.info.render.calls,tris:renderer.info.render.triangles};
};
let before,after,ref,final;
try{
 before=draw(true);ref=maps();
 after=draw(false);final=maps();
}finally{
 frusta.forEach((f,i)=>{f.intersectsObject=orig[i]; f.intersectsBox=broad[i]});
}
const diff=ref.map((data,i)=>{let n=0;for(let j=0;j<data.length;j++) if(data[j]!==final[i][j])n++;return n});
const compare=frusta.map((fr,i)=>{
 const list=Array.from(objects[i]);
 const sphere=T.Frustum.prototype.intersectsObject.bind(fr);
 const cost=(test)=>{
   let passes=0;
   const start=performance.now();
   for(let j=0;j<100;j++)for(const mesh of list)if(test(mesh))passes++;
   return (performance.now()-start)/100;
 };
 let base=[],filtered=[];
 for(let i=0;i<7;i++){base.push(cost(sphere));filtered.push(cost(fr.intersectsObject))}
 const med=a=>a.sort((x,y)=>x-y)[3];
 return {n:list.length,sphere:med(base),refined:med(filtered)};
});
return {before,after,diff,compare};
})()
