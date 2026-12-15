import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build, preview } from 'vite';
import { openShot } from './shot.mjs';

const dir = mkdtempSync(join(tmpdir(), 'vv-releases-'));
const old = join(dir, 'old'), current = join(dir, 'current');
let server, shot;
try {
  for (const [i, outDir] of [old, current].entries()) {
    Object.assign(process.env, { GITHUB_RUN_NUMBER: String(79+i), GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abcdef0', VITE_SENTRY_DSN: '' });
    await build({ logLevel: 'error', build: { outDir, emptyOutDir: true } });
  }
  const version = root => JSON.parse(readFileSync(join(root, 'version.json'))).version;
  const previous = version(old), latest = version(current);
  assert.notEqual(previous, latest);
  server = await preview({ build: { outDir: current }, preview: { host: '127.0.0.1', port: 0 } });
  const url = server.resolvedUrls.local[0];
  shot = await openShot({ url, mobile: true });
  const { page, waitReady } = shot;
  assert.deepEqual(shot.problems, []);
  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  const oldFiles = new Map([['/', readFileSync(join(old, 'index.html'))]]);
  const assets = join(old, 'assets', previous);
  for (const f of readdirSync(assets)) oldFiles.set('/assets/' + previous + '/' + f, readFileSync(join(assets, f)));

  let scenario, documents, checks, misses, serveOld;
  page.on('request', req => {
    const { pathname, searchParams, origin } = new URL(req.url());
    if (origin !== new URL(url).origin) return req.continue();
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      if (++documents > 2) return req.abort();
      serveOld = scenario === 'stuck' || (scenario === 'rollout' && !searchParams.has('v'));
    }
    // The first freshness check succeeds just before the release is replaced.
    if (pathname === '/version.json') {
      checks++;
      if (scenario === 'offline') return req.abort('internetdisconnected');
      if (serveOld && checks === 1) return req.respond({ contentType: 'application/json', body: JSON.stringify({ version: previous }) });
    }
    if (/\/main-[^/]+\.css$/.test(pathname) && scenario !== 'healthy') {
      if (serveOld || scenario === 'missing' || scenario === 'offline') {
        misses++;
        if (scenario === 'offline') return req.abort('internetdisconnected');
        return req.respond({ status: 404, contentType: 'text/css', body: '' });
      }
    }
    if (serveOld && oldFiles.has(pathname)) {
      const contentType = pathname === '/' ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
      return req.respond({ body: oldFiles.get(pathname), contentType });
    }
    return req.continue();
  });
  for (scenario of ['rollout', 'stuck', 'missing', 'offline']) {
    documents = checks = misses = 0;
    await page.goto(url + '?debug=1&case=' + scenario + '#keep', { waitUntil: 'domcontentloaded' })
      .catch(e => { if (!e.message.includes('ERR_ABORTED')) throw e; });
    await page.waitForFunction(() => document.querySelector('#vv-crash') || window.__vv?.ready, { timeout: 90000 });
    const dialog = !!await page.$('#vv-crash');
    console.log({ scenario, documents, checks, misses, dialog, url: page.url() });
    assert.ok(misses > 0);
    if (dialog) assert.match(await page.$eval('#vv-crash pre', el => el.textContent), /Unable to preload CSS for/);
    assert.equal(documents, ['rollout', 'stuck'].includes(scenario) ? 2 : 1);
    assert.equal(dialog, scenario !== 'rollout');
    assert.equal(new URL(page.url()).hash, '#keep');
    assert.equal(new URL(page.url()).searchParams.get('case'), scenario);
    if (!dialog) {
      assert.equal(new URL(page.url()).searchParams.get('v'), latest);
      assert.equal(new URL(page.url()).searchParams.has('vvRetry'), false);
      await waitReady();
    }
  }
  scenario = 'healthy';
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#vv-crash button.primary')]);
  await waitReady();
  assert.equal(await page.$('#vv-crash'), null);
  console.log('Restart loaded the current game');
} finally {
  await shot?.close();
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
}
