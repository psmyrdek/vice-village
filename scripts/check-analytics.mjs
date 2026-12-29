// Run the actual production entry point with the real hostname and a synthetic Google tag.
// All browser requests are intercepted: this test must never write to an Analytics property.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { openShot } from './shot.mjs';

const dir = mkdtempSync(join(tmpdir(), 'vv-analytics-'));
const origin = 'https://vicevillage.pl';
const id = 'G-TEST000000';
const key = 'vv.analytics-consent.v1';
process.env.VITE_GA_MEASUREMENT_ID = id;
process.env.VITE_SENTRY_DSN = '';
let server;
try {
  await build({ logLevel: 'error', build: { outDir: dir, emptyOutDir: true } });
  server = await preview({ build: { outDir: dir }, preview: { host: '127.0.0.1', port: 0 } });
  const local = server.resolvedUrls.local[0];
  for (const viewport of ['1440x810', '390x844', '844x390']) {
    const mobile = viewport !== '1440x810';
    const vendorRequests = [];
    const errors = [];
    let delayTag;
    const beforeNavigate = async page => {
      await page.setCacheEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', async req => {
        try {
          const parsed = new URL(req.url());
          if (parsed.origin === origin || parsed.origin === new URL(local).origin) {
            const response = await fetch(new URL(parsed.pathname + parsed.search, local));
            await req.respond({ status: response.status, contentType: response.headers.get('content-type') || 'application/octet-stream', body: Buffer.from(await response.arrayBuffer()) });
          } else if (parsed.hostname === 'www.googletagmanager.com' && parsed.pathname === '/gtag/js') {
            vendorRequests.push(req.url());
            if (delayTag) await delayTag;
            // Fake tag, network-silent. Record whether the disable flag blocks cookie creation.
            await req.respond({ contentType: 'application/javascript', body: `window.__fakeTagLoaded = true; if (!window['ga-disable-${id}']) document.cookie = 'vv_analytics_ga=fixture; Path=/; Secure';` });
          } else if (['www.google-analytics.com', 'region1.google-analytics.com', 'analytics.google.com'].includes(parsed.hostname)) {
            vendorRequests.push(req.url());
            await req.abort();
          } else if (['blob:', 'data:'].includes(parsed.protocol)) await req.continue();
          else await req.abort();
        } catch (error) { errors.push(String(error)); }
      });
    };
    const shot = await openShot({ url: `${origin}/?case=private-value#secret`, mobile, viewport, beforeNavigate, swiftshader: true, fresh: true });
    const { page } = shot;
    try {
      const selector = '#analytics-consent';
      const visible = () => page.$eval(selector, el => !el.hidden);
      const snapshot = () => page.evaluate(({ id, key }) => ({
        disabled: window[`ga-disable-${id}`], preference: localStorage.getItem(key),
        commands: (window.dataLayer || []).map(x => Array.from(x)),
        cookies: document.cookie.split(';').map(x => x.trim()),
        tags: document.querySelectorAll('script[src*="googletagmanager.com"]').length,
      }), { id, key });
      assert.equal(await visible(), true);
      assert.equal(vendorRequests.length, 0);
      let state = await snapshot();
      assert.equal(state.disabled, true);
      assert.equal(state.tags, 0);
      assert.deepEqual(state.commands, []);
      assert.equal(state.cookies.some(x => x.startsWith('vv_analytics_ga=')), false);
      const fit = await page.$eval(selector, el => {
        const box = el.getBoundingClientRect();
        const buttons = [...el.querySelectorAll('.analytics-actions button')].map(button => ({ box: button.getBoundingClientRect(), style: getComputedStyle(button) }));
        return {
          inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          equal: buttons[0].box.width === buttons[1].box.width && buttons[0].style.backgroundColor === buttons[1].style.backgroundColor && buttons.every(x => x.box.height >= 44),
        };
      });
      assert.deepEqual(fit, { inside: true, equal: true });
      await page.click('#analytics-refuse');
      assert.equal(await visible(), false);
      state = await snapshot();
      assert.equal(state.preference, 'denied');
      assert.equal(state.tags, 0);
      assert.equal(vendorRequests.length, 0);
      // Actual reload must respect the persisted refusal (not merely hide the banner).
      await page.reload({ waitUntil: 'domcontentloaded' });
      await shot.waitReady();
      assert.equal(await visible(), false);
      assert.equal((await snapshot()).tags, 0);
      assert.equal(vendorRequests.length, 0);
      if (mobile) {
        await page.click('#mobile-more');
        await page.click('#mobile-menu [data-analytics-settings]');
      } else await page.click('.analytics-desktop-settings');
      assert.equal(await visible(), true);
      await page.click('#analytics-accept');
      await page.waitForFunction(() => window.__fakeTagLoaded && (window.dataLayer || []).some(x => x[0] === 'event' && x[1] === 'page_view'));
      state = await snapshot();
      assert.equal(state.preference, 'granted');
      assert.equal(state.disabled, false);
      assert.equal(state.tags, 1);
      assert.equal(vendorRequests.length, 1);
      assert.equal(state.cookies.includes('vv_analytics_ga=fixture'), true);
      const consent = state.commands.find(x => x[0] === 'consent');
      assert.deepEqual(consent[2], { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
      const config = state.commands.find(x => x[0] === 'config');
      assert.equal(config[2].allow_google_signals, false);
      assert.equal(config[2].allow_ad_personalization_signals, false);
      assert.equal(config[2].send_page_view, false);
      const events = state.commands.filter(x => x[0] === 'event');
      assert.equal(events.length, 1);
      assert.deepEqual(events[0], ['event', 'page_view', { page_location: `${origin}/`, page_title: 'Vice Village', page_referrer: '', ignore_referrer: true, send_to: id }]);
      assert.equal(JSON.stringify(state.commands).includes('private-value'), false);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await shot.waitReady();
      await page.waitForFunction(() => window.__fakeTagLoaded && (window.dataLayer || []).some(x => x[0] === 'event'));
      assert.equal(await visible(), false);
      assert.equal(vendorRequests.length, 2);
      if (mobile) { await page.click('#mobile-more'); await page.click('#mobile-menu [data-analytics-settings]'); }
      else await page.click('.analytics-desktop-settings');
      await page.click('#analytics-refuse');
      state = await snapshot();
      assert.equal(state.preference, 'denied');
      assert.equal(state.disabled, true);
      assert.equal(state.cookies.some(x => x.startsWith('vv_analytics_ga=')), false);
      assert.equal(vendorRequests.length, 2);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await shot.waitReady();
      assert.equal((await snapshot()).tags, 0);
      assert.equal(vendorRequests.length, 2);
      assert.equal(await visible(), false);
      if (!mobile) {
        // Revocation while the script download is still pending must not configure the tag.
        let releaseTag;
        delayTag = new Promise(resolve => { releaseTag = resolve; });
        await page.click('.analytics-desktop-settings');
        await page.click('#analytics-accept');
        await page.waitForFunction(() => document.querySelector('script[src*="googletagmanager.com"]'));
        await page.click('.analytics-desktop-settings');
        await page.click('#analytics-refuse');
        releaseTag();
        await page.waitForFunction(() => localStorage.getItem('vv.analytics-consent.v1') === 'denied');
        state = await snapshot();
        assert.equal(state.disabled, true);
        assert.equal(state.commands.some(x => x[0] === 'config' || x[0] === 'event'), false);
        assert.equal(state.cookies.some(x => x.startsWith('vv_analytics_ga=')), false);
        delayTag = undefined;
        // The same production bundle on its localhost preview must never load Analytics.
        await page.goto(local, { waitUntil: 'domcontentloaded' });
        await shot.waitReady();
        assert.equal(await visible(), false);
        assert.equal((await snapshot()).tags, 0);
      }
      assert.deepEqual(errors, []);
      console.log(`${viewport}: first visit, refusal and reload, opt-in, granted reload, revocation and reload passed (fake tag only).`);
    } finally { await shot.close(); }
  }
} finally { await server?.close(); rmSync(dir, { recursive: true, force: true }); }
