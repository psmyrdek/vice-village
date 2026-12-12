// Start at Szałas, take the existing road to the marina and double back.
(async () => {
  const v=__vv;
  v.map(true);
  document.querySelector('.play-open').click();
  document.querySelectorAll('.play-panel nav button')[0].click();
  const select=()=>[...document.querySelectorAll('.play-entry')].find(e=>e.textContent.includes('Sąsiedzi')).click();
  select();
  await v.frames(4);
  const road=v.runRoute('pomost',3).points.map(p=>[p[0],p[2]]);
  const states=[];
  for(const path of [road,road.slice().reverse()]){
    v.autopilot({points:path,maxKmh:68});
    for(let i=0;i<550;i++){
      const r=v.runs().loop;
      if(r.index!==states.at(-1)?.index) states.push(r);
      if(!r.target || (r.index===3 && path===road) || v.pilot().unsticks>4 || v.pilot().done) break;
      await v.frames(4);
    }
    v.autopilot(null);
  }
  const last=states.at(-1);
  const saved=v.progress('flush').doc.loops[last.id];
  if(last.index!==4 || !saved) throw Error(JSON.stringify({states,pos:v.state().pos}));
  return {states,saved};
})()
