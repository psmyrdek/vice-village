# Vehicle frame baselines

Captured by the frame service at 960×540, DPR 1, side camera, 14:00, clear
weather, coasting with all controls released. Start `npm run frames` and
append each `path` in `scenes.json` to `http://127.0.0.1:5399` to reproduce.
Each scene records both the Node prediction and Chrome sample.

- `kerb-30.png` and `kerb-60.png` show the MTB after 17/30 s and 34/60 s
  respectively. A 22.5 km/h approach produces 82 and 143 cm of lift at this
  instant. Peak lift is measured separately by the tests.
- `przegibek-up.png` and `przegibek-down.png` show the car after 1.5 s on
  opposite headings along the same 10% grade. Both finish at 11.2 km/h from
  21.6 km/h. The level control finishes at the same speed.

The original files and top-level measurements above are the failing baselines.
The four `after-*.png` files repeat those exact paths after the fixes, with
measurements under `after` in each scene. The MTB stays grounded at both rates
(within 5 mm of the surface in Chrome). The car finishes at 6.7 km/h uphill
and 15.7 km/h downhill. The level control remains at 11.2 km/h.
