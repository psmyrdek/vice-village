# ul. Widokowa: the second way up to Przełęcz Kocierska

ul. Widokowa (OSM way 238171945, 1.44 km, one lane, up to about 20 %) used to stop 310 m below DW 781.
It now runs down to ul. Turystyczna, which is drawn from DW 781 in the valley (2.36 km), so the two
make a loop with DW 781.

`npm run shot`, clear weather, 14:00 (`night` 22:00). `before/` is the deployed game (`--live`),
`after/` this change, the same `scenes.json`; `mobile/` is 390x844 at DPR 2 (`scenes-mobile.json`).

- `junction`: where it leaves DW 781 below the pass
- `stub-end`, `night`: where the road used to end
- `upper`, `middle`: the open hillside with its houses
- `climb`: the steep part in the woods, on the road bike
- `foot`: the junction with ul. Turystyczna
- `turystyczna`, `spokojne`: ul. Turystyczna along the Kocierzanka, the bridge to os. Spokojne
- `aerial`: the whole hillside

Where `before` shows no road, the game put the player back at the edge of the playable area, so the
views from the car differ.
