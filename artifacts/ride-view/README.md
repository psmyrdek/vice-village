# Gameplay views

The before directories are from 804d91f. Both sets use the normal gameplay camera and HUD. The starting positions, times and weather are fixed in scenes.json. Traffic, the train and shadow refresh frames vary. The MTB can roll a little on the slope.

- start.png shows the car approaching the railway crossing.
- beskidzka.png and cloudy.png show the road cyclist in clear and cloudy weather.
- pass.png shows the MTB and forest on Przegibek.
- rain.png and night.png show a road in the streamed basin in rain and at night.

    npm run shot -- artifacts/ride-view/after-desktop/ --strict --scenes artifacts/ride-view/scenes.json

Change the folder to after-portrait with --mobile or after-landscape with --mobile --viewport 844x390. Each scene checks invalid pixels, normals and static transforms. The final set also checks tree attachment at the start and on the pass.
