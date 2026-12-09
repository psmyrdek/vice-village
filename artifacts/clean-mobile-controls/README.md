# Clean mobile controls

Before/after screenshots use matching 390×844 portrait and 844×390 landscape
viewports, DPR 1, the initial spawn and chase camera, 13:00, and a closed crossing.
Frames are held at that initial state for comparison.

- `before-*.png`: crossing notice, steering caption, and pedal captions.
- `after-*.png`: touch controls only, with the notice and captions removed.
- `checks.json`: no notice/captions, accessible icon-only pedals, controls visible
  during the intro, actual touch-only departure through the crossing, and mode labels.

The caption removal changes presentation only. Touch input, crossing collisions,
vehicle and swimming behaviour, and the loading-screen indicator keep their existing
behaviour. Verified with the real opening sequence in headless Chrome touch
emulation and `npm run build`; not a physical-phone performance test.
