# Loading screen: views from the game and rings that never stop

- `before-*.png`: two bars on a plain background (deployed v126).
- `after-desktop-*.jpg`, `after-mobile-*.jpg`, `after-landscape.jpg`: frames of a real load (CPU slowed 2 times).
- `scenes-wide.json`, `scenes-tall.json`: the views in `public/loading/`. Shot at 1920x1080 and 900x1500 with
  `--tier desktop --features traffic=0,villagers=0,loops=0,winter=0`, then `cwebp -q 74` to 1600 and 780 px wide.
