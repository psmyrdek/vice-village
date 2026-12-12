(async () => {
  const mesh = __vv.scene.getObjectByName('precipitation')
  const w = __vv.state().weather
  if (w.snow !== 1 || w.rain || w.snowCover !== 1 || w.grip !== 0.62 || !mesh.visible) throw Error(JSON.stringify(w))
  __vv.features('snow=0')
  await __vv.frames(3)
  if (mesh.visible || __vv.state().weather.grip !== w.grip) throw Error('Snow switch')
  __vv.features('snow=1')
  await __vv.frames(3)
  if (!mesh.visible) throw Error('Snow resume')
  const {pixels, badNormals} = __vv.nanCheck()
  if (pixels || badNormals) throw Error('Invalid pixels or normals')
  return {pixels, badNormals, flakes: mesh.geometry.drawRange.count / 6}
})()
