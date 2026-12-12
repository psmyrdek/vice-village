(async () => {
  const v = __vv
  const mesh = v.scene.getObjectByName('precipitation')
  const weather = () => v.state().weather
  const until = async predicate => {
    for (let i=0; i<180; i++) {
      if (predicate(weather())) return weather()
      await v.frames(1)
    }
    throw Error(JSON.stringify(weather()))
  }
  v.weatherTransition('overcast',0.4,90)
  const thaw = await until(w => !w.snow && !mesh.visible && w.snowCover < 1 && w.wetness > 0)
  v.weatherTransition('snow',0.4,90)
  const settling = await until(w => w.snow === 1 && mesh.visible && w.snowCover > thaw.snowCover)
  await v.apply({weather:'storm'})
  const storm = await until(w => w.rain === 1 && !w.snow && !w.snowCover && mesh.visible)
  v.features('rain=0')
  await v.frames(2)
  if (mesh.visible) throw Error('Rain switch failed')
  v.features('rain=1')
  await v.apply({weather:'clear'})
  const clear = await until(w => !w.rain && !w.snow && !w.snowCover && w.grip === 1 && !mesh.visible)
  await v.apply({weather:'fog'})
  const cycle = () => {
    if (v.state().quality.tier === 'mobile') {
      document.querySelector('[data-mobile-action="KeyP"]').click()
    } else {
      for (const type of ['keydown','keyup']) window.dispatchEvent(new KeyboardEvent(type,{code:'KeyP'}))
    }
  }
  cycle()
  const manual = await until(w => w.snow === 1 && w.snowCover === 1 && w.grip === 0.62)
  cycle()
  await until(w => w.state === 'clear' && !w.snow && !w.snowCover && !mesh.visible && w.grip === 1)
  await v.apply({weather:'snow'})
  return {thaw,settling,storm,clear,manual}
})()
