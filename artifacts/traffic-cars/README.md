# Simple traffic cars — verification captures

NPC traffic is now six low-poly body types built in code (`src/world/TrafficCarModels.ts`)
instead of nine scanned GLB models. All captures: ul. Sportowa, weather clear, 1440×810
unless noted. The lineups are stationary copies of one car of each type, placed on the
road by the capture's `--eval`; left to right or right to left: hatchback, sedan, kombi,
SUV, city car, van.

- `lineup-front-day.png`, `lineup-back-day.png`, `close-back-day.png` — 13:00
- `lineup-front-night.png`, `lineup-back-night.png` — 21:30, head and tail lamps lit
- `phone-street.png` — 390×844 phone view (mobile tier) with live traffic
- `before/*.png` — three of the old models (Porsche, Silvia, Volvo) for comparison

Phone view, same scene before → after (`__vv.memory()` and `state().render`):

- textures, uncompressed on the GPU: 275 MB → 72 MB (176 → 59 textures)
- geometry buffers: 60 MB → 27 MB
- draw calls per frame: 413 → 228; triangles: 1.44 M → 1.15 M
- shader programs: 306 → 239
- model files shipped: 22 MB → 0 (`public/models/traffic/` is gone)

Measured in headless Chrome on a desktop GPU; no iPhone was available.
