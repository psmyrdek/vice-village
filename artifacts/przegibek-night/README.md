# Night ride up Przegibek: sinking wheels and torn road markings

`before-*` / `after-*` pairs are the same frame of the same ride: road bike held at 60 km/h from
Międzybrodzie (route s 5500 m) to Przełęcz Przegibek, 23:00, clear, 1280x720, traffic off.

- `sunk-climb`: s 9100 m, (-1880, -8065). The asphalt floated 0.63 m over the ground the bike stands on.
- `lamp-halo`: square glow round street lamps; the bloom's blur was cut off at one sigma.
- `hairline-crack`: bright line across the asphalt where a cut triangle met a whole one.
- `edge-line-torn`: s 8753 m. Lines interpolated over triangles spanning several sections of a bend.
- `edge-line-missing`: s 9423 m. A way segment of zero length drew the carriageway to a point.
- `mobile-*`, `basin-*`, `core-*`, `day-*`: the same checks on a phone, in Żywiec, on ul. Beskidzka, by day.

Tyre (or foot) height against the drawn road, metres, negative = sunk (mean / deepest):

- Whole climb, road bike: before -0.057 / -0.633, after 0.000 / -0.040
- Przegibek s 8700-9500: car -0.100 / -0.635, after 0.001 / -0.071; MTB -0.082 / -0.616, after 0.019 / -0.037;
  on foot (s 9000-9200) -0.274 / -0.637, after -0.004 / -0.010; road bike on a phone -0.101 / -0.633, after 0.000 / -0.050
- Core, ul. Beskidzka: road bike -0.011 / -0.140, after 0.000 / -0.021; car -0.010 / -0.148, after 0.000 / -0.021
- Outer basin, Żywiec: car -0.053 / -0.341, after 0.001 / -0.036; MTB -0.036 / -0.325, after 0.018 / -0.041

`scripts/ride.mjs` repeats the ride and the measurement (options in its header). It uses
`__vv.autopilot({ road: 'przegibek', cruise: true })` and `__vv.contacts()`.
