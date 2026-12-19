# Slalom na Skrzycznem

`scenes.json` ustawia pieszego na szczycie przed każdym startem. `finish.js` naciska F, wybiera sprzęt i prowadzi zawodnika klawiszami A i D przez wszystkie bramki przy stałym kroku 30 Hz. Test wymaga ukończenia przejazdu bez kar i zapisania wyniku w bieżącej sesji. Na obu rozmiarach ekranu kieruje klawiaturą.

- `ski.png` i `snowboard.png` pokazują metę na komputerze (1440 × 810, DPR 1).
- `mobile/ski.png` i `mobile/snowboard.png` pokazują metę na telefonie (390 × 844, DPR 2).

```sh
dir=artifacts/skrzyczne/winter-test
npm run shot -- "$dir/" --scenes "$dir/scenes.json" --eval "@$dir/finish.js" --strict
npm run shot -- "$dir/mobile/" --mobile --scenes "$dir/scenes.json" --eval "@$dir/finish.js" --strict
```
