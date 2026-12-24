# Loading views

Before and after captures show the actual load on desktop, portrait mobile and landscape mobile. The first backdrop and the progress rings remain. The place name at the top is removed from all five slides. Download progress varies by run.

    npm run shot -- /private/tmp/loaded.png --pos 2347,872,225 --time 14 --weather clear --loading artifacts/loading-no-captions/after-desktop.png --strict

Use --mobile for portrait and --mobile --viewport 844x390 for landscape, changing the filename to match.
