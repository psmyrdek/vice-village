// Deterministic consent lifecycle checks without a browser or any external requests.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installAnalytics } from '../src/analytics/Analytics.ts';

const id = 'G-TEST000000';
const key = 'vv.analytics-consent.v1';
const disable = `ga-disable-${id}`;
class Element extends EventTarget {
  hidden = true;
  isConnected = true;
  textContent = '';
  click() { this.dispatchEvent(new Event('click')); }
  focus() {}
  blur() {}
  closest() { return null; }
  remove() { this.isConnected = false; }
}
function browser(preferences = new Map(), cookies = new Map(), blockedStorage = false) {
  const ids = ['analytics-consent', 'analytics-accept', 'analytics-refuse', 'analytics-close', 'analytics-status', 'analytics-title'];
  const nodes = new Map(ids.map(id => [id, new Element()]));
  const opener = new Element();
  const scripts = [];
  const win = new EventTarget();
  globalThis.window = win;
  globalThis.localStorage = {
    getItem(name) { if (blockedStorage) throw Error('blocked'); return preferences.get(name) ?? null; },
    setItem(name, value) { if (blockedStorage) throw Error('blocked'); preferences.set(name, value); },
  };
  globalThis.document = {
    getElementById: name => nodes.get(name) || null,
    querySelectorAll: () => [opener],
    createElement: () => new Element(),
    head: { appendChild: node => scripts.push(node) },
    get cookie() { return [...cookies].map(([name, value]) => `${name}=${value}`).join('; '); },
    set cookie(value) {
      const [pair, ...attrs] = value.split(';');
      const [name, content] = pair.split('=');
      if (attrs.some(x => x.trim() === 'Max-Age=0')) cookies.delete(name);
      else cookies.set(name, content);
    },
  };
  installAnalytics(id);
  return { win, scripts, preferences, cookies, banner: nodes.get('analytics-consent'), accept: nodes.get('analytics-accept'), refuse: nodes.get('analytics-refuse'), opener,
    commands: () => (win.dataLayer || []).map(x => Array.from(x)) };
}

test('unknown and refusal never load the tag; refusal persists on reload', () => {
  let b = browser();
  assert.equal(b.banner.hidden, false);
  assert.equal(b.win[disable], true);
  assert.deepEqual(b.scripts, []);
  assert.deepEqual(b.commands(), []);
  b.refuse.click();
  assert.equal(b.banner.hidden, true);
  assert.equal(b.preferences.get(key), 'denied');
  b = browser(b.preferences);
  assert.equal(b.banner.hidden, true);
  assert.equal(b.win[disable], true);
  assert.deepEqual(b.scripts, []);
  assert.deepEqual(b.commands(), []);
});

test('acceptance loads once with restrictive settings and canonical-only page-view; revocation disables and clears only own cookies', () => {
  let b = browser();
  b.accept.click();
  assert.equal(b.banner.hidden, true);
  assert.equal(b.preferences.get(key), 'granted');
  assert.equal(b.win[disable], false);
  assert.equal(b.scripts.length, 1);
  assert.equal(b.scripts[0].src, `https://www.googletagmanager.com/gtag/js?id=${id}`);
  assert.equal(b.scripts[0].referrerPolicy, 'no-referrer');
  assert.deepEqual(b.commands()[0], ['consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }]);
  assert.equal(b.commands().some(x => x[0] === 'config' || x[0] === 'event'), false);
  b.scripts[0].dispatchEvent(new Event('load'));
  const config = b.commands().find(x => x[0] === 'config');
  assert.equal(config[2].allow_google_signals, false);
  assert.equal(config[2].allow_ad_personalization_signals, false);
  assert.equal(config[2].send_page_view, false);
  assert.deepEqual(b.commands().filter(x => x[0] === 'event'), [['event', 'page_view', { page_location: 'https://vicevillage.pl/', page_title: 'Vice Village', page_referrer: '', ignore_referrer: true, send_to: id }]]);
  b.opener.click();
  b.accept.click();
  assert.equal(b.scripts.length, 1);
  assert.equal(b.commands().filter(x => x[0] === 'event').length, 1);
  b.cookies.set('vv_analytics_ga', 'abc');
  b.cookies.set('vv_analytics_ga_TEST000000', 'abc');
  b.cookies.set('other', 'keep');
  const count = b.commands().length;
  b.opener.click();
  b.refuse.click();
  assert.equal(b.win[disable], true);
  assert.equal(b.preferences.get(key), 'denied');
  assert.equal(b.commands().length, count);
  assert.deepEqual([...b.cookies], [['other', 'keep']]);
  b = browser(b.preferences, b.cookies);
  assert.equal(b.banner.hidden, true);
  assert.deepEqual(b.scripts, []);
});

test('stored grant loads on next visit; cross-tab denial cancels initialization in flight', () => {
  const b = browser(new Map([[key, 'granted']]));
  assert.equal(b.banner.hidden, true);
  assert.equal(b.scripts.length, 1);
  const first = b.scripts[0];
  b.preferences.set(key, 'denied');
  const change = new Event('storage');
  Object.defineProperty(change, 'key', { value: key });
  b.win.dispatchEvent(change);
  assert.equal(b.win[disable], true);
  assert.equal(first.isConnected, false);
  first.dispatchEvent(new Event('load'));
  assert.equal(b.commands().some(x => x[0] === 'config' || x[0] === 'event'), false);
  b.opener.click();
  b.accept.click();
  assert.equal(b.scripts.length, 2);
  b.scripts[1].dispatchEvent(new Event('load'));
  assert.equal(b.commands().filter(x => x[0] === 'event').length, 1);
});

test('unavailable storage is fail-closed but the choice still works for the open page', () => {
  const b = browser(new Map(), new Map(), true);
  assert.equal(b.banner.hidden, false);
  assert.equal(b.win[disable], true);
  assert.deepEqual(b.scripts, []);
  b.accept.click();
  assert.equal(b.win[disable], false);
  b.opener.click();
  b.refuse.click();
  assert.equal(b.win[disable], true);
  assert.equal(b.preferences.size, 0);
});
