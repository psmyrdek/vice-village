(async () => {
  const v=__vv, results=[];
  for(const id of ['szus','przegibek','zapora','pomost','zywiec']){
    v.map(true);
    document.querySelector('.play-open').click();
    document.querySelectorAll('.play-panel nav button')[1].click();
    document.querySelector('[data-run="'+id+'"]').click();
    for(let i=0;i<500 && (v.isJumping() || v.runs().phase!=='running');i++) await v.frames(1);
    const r=v.runs();
    results.push([id,r.id,r.phase,v.state().vehicle,v.state().pos,r.hold]);
    if(r.id!==id || r.phase!=='running' || r.gates.find(g=>g.id===id).mover!==v.state().vehicle) throw Error(JSON.stringify(results));
  }
  return results;
})()
