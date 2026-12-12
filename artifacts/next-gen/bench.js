(async () => {
  const v = __vv;
  const drive = v.state().pos[2] > 3000 || v.runs().id === 'zywiec';
  if (drive) {
    for(let i=0;i<400 && v.runs().phase !== 'running';i++) await v.frames(1);
    if(v.runs().phase !== 'running') throw Error('gate');
    v.autopilot({run:'zywiec'});
  }
  const samples = [];
  for(let i=0;i<120;i++){
    await v.frames(1);
    samples.push(v.state().render);
  }
  if(drive) v.autopilot(null);
  return {drive, distance:v.runs().progress, ...Object.fromEntries(['calls','triangles','jsMs'].map(k=>[k,samples.map(s=>s[k]).sort((a,b)=>a-b)[60]]))};
})()
