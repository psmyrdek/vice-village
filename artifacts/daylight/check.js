(() => {
  const v=__vv, [x,,z]=v.state().pos;
  const {pixels,badNormals}=v.nanCheck();
  const trees=v.treeCheck(x,z,500).all;
  const drift=v.frozen().drift;
  const maps=new Set();
  let paint=false, glass=false, crowns=0;
  v.scene.traverse(o=>{
    const m=o.material;
    if(m?.map?.name==='canopy-leaves') {
      maps.add(m.map);
      if(!o.geometry.attributes.uv || m.alphaTest!==0.48) throw Error('foliage mapping');
      crowns++;
    }
    if(m?.name==='paint-0') paint=!m.envMap;
    if(m?.name==='glass-1') glass=!m.envMap;
  });
  const result={pixels,badNormals,trees,drift,crowns,textures:maps.size,paint,glass};
  if(!v.scene.environment || !paint || !glass || maps.size!==1 || pixels || badNormals || drift.length || trees.floating)
    throw Error(JSON.stringify(result));
  return result;
})()
