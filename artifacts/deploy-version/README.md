# Deployment versions

Pages uses the workflow run number, attempt and seven characters of the Git commit. Local builds use a timestamp and the dev server shows dev. Vite gives every build its own JS and CSS directory. Public file requests use the same version in the query, including the five terrain preloads. This trades an initial download on each deployment for cache reuse within that release.

The HTML checks version.json once during loading. A mismatch replaces the current URL with a versioned copy, preserving other parameters and the fragment. An offline check, repeated mismatch for the same version or a response after loading leaves play alone. A page cached before this change has no check and may need a one-time refresh.

## Verification

The before and after directories show the loading screen and Tresna in desktop, portrait and landscape layouts. Before uses the dev server at 6245aa4. After uses a production preview with simulated Pages version 123.2-6245aa4. The captured loading stage can differ. The three previews each recorded two versioned bundles, 35 public files and one request per terrain preload. Mobile is Chrome emulation.

Run from the repository root. Start the preview in one terminal and run shot in another. Add --mobile for portrait or --mobile --viewport 844x390 for landscape. Increment GITHUB_RUN_ATTEMPT to verify a second build with unchanged source.

```sh
GITHUB_RUN_NUMBER=123 GITHUB_RUN_ATTEMPT=2 GITHUB_SHA=6245aa4 npm run build -- --base /vice-village/
node artifacts/deploy-version/verify.mjs
node_modules/.bin/vite preview --base /vice-village/ --port 5374
D=artifacts/deploy-version
npm run shot -- "$D/after-desktop" --scenes "$D/scenes.json" --loading "$D/after-desktop/loading.png" --state --url http://localhost:5374/vice-village/ --eval @"$D/check.js"
```
