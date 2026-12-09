# GitHub Pages deployment

Site: https://psmyrdek.github.io/vice-village/

## Automatic deployment

`.github/workflows/pages.yml` runs on every push to `main` or `master` and supports
`workflow_dispatch`. `main` is the current default branch; it has not been renamed.
Either publishing branch updates the same site, so use one as the active release
branch. A shared concurrency group prevents simultaneous Pages deployments.

The build job uses Node.js 24, installs the exact `package-lock.json` dependencies
with `npm ci`, checks day/night aircraft scheduling with `npm run test:sky`, then
runs TypeScript and Vite through `npm run build`. It uploads
only `dist/`. The deployment job publishes that artifact to the `github-pages`
environment. Only that job receives `pages: write` and `id-token: write`.
Actions are pinned to commit SHAs with their release versions in comments.

The workflow reads Pages' actual `base_path` and passes it to Vite's `--base`
option. This repository normally uses `/vice-village/`. HTML, JS, CSS, player
and traffic models, Draco decoders, and engine samples resolve beneath that
prefix. Relative terrain textures and chunk requests resolve from the site URL.
No origin, coordinates, physics, or world bounds change during deployment.

## Repository setup with GitHub CLI

An administrator enables Pages once with GitHub Actions as its publishing source:

```bash
gh api --method POST repos/psmyrdek/vice-village/pages -f build_type=workflow
```

If Pages already exists with a branch publishing source, switch it:

```bash
gh api --method PUT repos/psmyrdek/vice-village/pages -f build_type=workflow
```

The `github-pages` environment must allow the branch used for deployment. If
environment branch restrictions are configured, allow `main` and `master`.
No personal token needs to be stored in Actions secrets; deployment uses
GitHub's built-in `GITHUB_TOKEN`.

## Manual deployment and status

```bash
gh workflow run pages.yml --ref main
gh run list --workflow pages.yml --limit 5
gh run watch RUN_ID --exit-status
gh api repos/psmyrdek/vice-village/pages
```

A successful build alone does not confirm publication: wait for the deployment
job, then open the site and check that models and the local audio samples load.

## Check the production URL prefix locally

```bash
npm run build -- --base /vice-village/
npm run preview -- --base /vice-village/ --host 127.0.0.1 --port 4174 --strictPort
```

Open http://127.0.0.1:4174/vice-village/ and check loading, player/traffic models,
terrain, touch or keyboard inputs, and engine audio after a user gesture.
Use the trailing slash. Assets should not be requested from `/models/` or
`/draco/` at the domain root.

## Troubleshooting

- Site returns 404: check Pages is enabled with `build_type: workflow`, and that
  the latest workflow's deployment job succeeded.
- Deployment is blocked: check Settings → Environments → github-pages for
  required reviews and allowed deployment branches.
- Missing models or decoders: check their network URLs include `/vice-village/`.
  Use `assetUrl()` for new domain-root public asset paths; Vite cannot rewrite
  arbitrary runtime strings.
- Radio unavailable: external live stations depend on their providers, HTTPS,
  and browser playback policy. The bundled engine audio is independent of them.

References: [Vite static deployment](https://vite.dev/guide/static-deploy.html),
[GitHub Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
