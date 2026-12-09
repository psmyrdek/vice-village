// Actual asphalt triangles from both runtime road builders. Spatial cells are only
// broad phase; clipping is exact in XZ. Height intervals classify stacked surfaces.
export function renderedRoadAudit(m,chunks) {
  const cells=new Map();let triangles=0;
  function insert(geo,id) {
    const p=geo.attributes.position,ix=geo.index;
    for(let i=0;i<(ix?.count??p.count);i+=3){
      const vertices=[0,1,2].map(j=>{const k=ix?ix.getX(i+j):i+j;return{x:p.getX(k),y:p.getY(k),z:p.getZ(k)};});
      const t={vertices,id,minY:Math.min(...vertices.map(v=>v.y)),maxY:Math.max(...vertices.map(v=>v.y))};
      const xs=vertices.map(v=>v.x),zs=vertices.map(v=>v.z);
      for(let x=Math.floor(Math.min(...xs)/50);x<=Math.floor(Math.max(...xs)/50);x++)for(let z=Math.floor(Math.min(...zs)/50);z<=Math.floor(Math.max(...zs)/50);z++) {
        const key=`${x}_${z}`,list=cells.get(key)??[];list.push(t);cells.set(key,list);
      }
      triangles++;
    }
    geo.dispose();
  }
  const core=m.buildRoadSurface(m.OSM_POLYLINES);
  for(const acc of [core.main,core.secondary,core.junctions])if(!acc.isEmpty)insert(acc.toGeometry(),'core:asphalt');
  const visited=new Set();
  for(const {data} of chunks)for(const r of data.roads){
    const key=`${r.id}:${r.points[0]}:${r.points.at(-1)}`;
    if(r.points.length<2||visited.has(key))continue;
    visited.add(key);insert(m.buildDrapedRoadGeo(r.points,r.width),r.id);
  }
  return {triangles,intersections(points,minY,maxY){
    const xs=points.map(p=>p.x),zs=points.map(p=>p.z),near=new Set();
    for(let x=Math.floor(Math.min(...xs)/50);x<=Math.floor(Math.max(...xs)/50);x++)for(let z=Math.floor(Math.min(...zs)/50);z<=Math.floor(Math.max(...zs)/50);z++)for(const t of cells.get(`${x}_${z}`)??[])near.add(t);
    const hits=new Map();
    const signedArea=points.reduce((s,p,i)=>{const q=points[(i+1)%points.length];return s+p.x*q.z-q.x*p.z;},0);
    for(const t of near){
      let polygon=t.vertices;
      for(let i=0;i<points.length&&polygon.length;i++){
        const a=points[i],b=points[(i+1)%points.length];
        const side=p=>((b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x))*Math.sign(signedArea);
        const output=[];
        for(let j=0;j<polygon.length;j++){
          const p=polygon[j],q=polygon[(j+1)%polygon.length],ps=side(p),qs=side(q);
          if(ps>=0)output.push(p);
          if((ps>=0)!==(qs>=0)) {const u=ps/(ps-qs);output.push({x:p.x+(q.x-p.x)*u,z:p.z+(q.z-p.z)*u});}
        }
        polygon=output;
      }
      if(polygon.length<3)continue;
      let width=Infinity;
      for(let i=0;i<polygon.length;i++){
        const a=polygon[i],b=polygon[(i+1)%polygon.length],dx=b.x-a.x,dz=b.z-a.z,len=Math.hypot(dx,dz);
        if(len<1e-8)continue;
        const projections=polygon.map(p=>(-dz*p.x+dx*p.z)/len);
        width=Math.min(width,Math.max(...projections)-Math.min(...projections));
      }
      // 10 cm minimum overlap width rejects Float32 noise and edge-only contact.
      if(!Number.isFinite(width)||width<=.1)continue;
      const severity=t.maxY+1.8<minY||t.minY>maxY+.5?'review':'certain';
      let id=t.id;
      if(id==='core:asphalt'){
        const x=polygon.reduce((s,p)=>s+p.x,0)/polygon.length,z=polygon.reduce((s,p)=>s+p.z,0)/polygon.length;
        id=[...m.ROADS].sort((a,b)=>m.pointToSegmentDistance(x,z,a.x1,a.z1,a.x2,a.z2)-m.pointToSegmentDistance(x,z,b.x1,b.z1,b.x2,b.z2))[0]?.id??id;
      }
      const key=`${id}:${severity}`;
      if(width>(hits.get(key)?.metres??0))hits.set(key,{road:id,severity,metres:width});
    }
    return [...hits.values()];
  }};
}
