(async () => {
  const v=__vv, counts=[];
  for(const on of [1,0,1]){
    v.features('chunkCull='+on);
    await v.frames(4);
    const calls=[];
    for(let i=0;i<8;i++){
      await v.frames(1);
      calls.push(v.state().render.calls);
    }
    counts.push(calls.sort((a,b)=>a-b)[4]);
  }
  if(counts[0]>counts[1] || counts[2]>counts[1]) throw Error(counts.join(','));
  return counts;
})()
