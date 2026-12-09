# Crash dialog — verification captures

Headless Chrome at a phone viewport (`npm run shot -- … --mobile`), crashes forced with
`__vv.crash()`. There is no "before": a crash used to leave a frozen or blank canvas.

- `dialog-frame-crash.png` — three failed frames in a row: the dialog over the stopped game
- `saved-shot.png` — the picture "Zrób zrzut" produces (shown full-screen for the capture):
  last frame at 96 km/h, with time, place, state and the error under it
- `dialog-graphics-lost.png` — 844×390 landscape, WebGL context lost (`__vv.crash('graphics')`)
