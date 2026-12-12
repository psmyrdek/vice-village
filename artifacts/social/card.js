// Capture-only composition for scripts/shot.mjs. Use the actual loading wordmark.
(() => {
  const logo = document.querySelector('.vv-logo').cloneNode(true)
  const frame = document.createElement('div')
  const icon = innerWidth <= 256
  const square = innerWidth === innerHeight
  frame.style.cssText = 'position:fixed;inset:0;display:flex;justify-content:center;align-items:flex-start;z-index:9999;background:linear-gradient(#04122a88,transparent 48%,transparent 82%,#050b2266)'
  logo.style.cssText = 'font-size:' + (square ? 24 : 15) + 'vw;margin-top:' + (square ? 10 : 2) + 'vw'
  if (icon) {
    frame.style.background = 'radial-gradient(ellipse at bottom,#331742,#07162a 80%)'
    frame.style.alignItems = 'center'
    logo.style.cssText = 'font-size:108vw;padding:0 0.1em 0 0'
    logo.querySelector('.vv-vice').textContent = 'V'
    logo.querySelector('.vv-village').remove()
  }
  document.querySelector('#game-root canvas').style.filter = 'brightness(1.13) saturate(1.22)'
  document.getElementById('game-root').append(frame)
  frame.append(logo)
})()
