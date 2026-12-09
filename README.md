# Vice Village

A Three.js + TypeScript driving and exploration game set around Zarzecze and
Jezioro Żywieckie. Drive the Skyline, ride either bike, explore on foot, or take
the boat out on the lake. Includes keyboard and mobile touch controls.

## Run locally

Requires Node.js 24 and npm.

```bash
npm ci
npm run dev
```

```bash
npm run build
npm run preview
```

Run the accelerated day/night sky-traffic checks with `npm run test:sky`.

## Play online

[Open the game on GitHub Pages](https://psmyrdek.github.io/vice-village/).

The [Pages workflow](.github/workflows/pages.yml) builds and deploys on pushes to
`main` and `master`, and can also be started manually. The repository currently
uses `main` as its default branch.

See [deployment documentation](docs/deployment.md) for Pages configuration,
local checks under the repository URL prefix, and troubleshooting.

Engine recording credits are in [public/audio/skyline/CREDITS.md](public/audio/skyline/CREDITS.md).
Mobile screenshots and verification notes are in [artifacts/mobile-ux](artifacts/mobile-ux/README.md).
