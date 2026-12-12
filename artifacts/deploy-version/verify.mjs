import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';

const html = readFileSync('dist/index.html', 'utf8');
const { version } = JSON.parse(readFileSync('dist/version.json', 'utf8'));
assert.ok(html.includes('Wersja ' + version + '<'));
assert.ok(!html.includes('__VV_VERSION__'));
assert.equal(html.split('?v=' + version + '" as="fetch"').length - 1, 5);
for (const ext of ['css','js']) {
  const path = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1])
    .find(url => url.endsWith('.' + ext));
  assert.ok(path?.includes('/assets/' + version + '/index-'), path);
}
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const page = 'https://example.test/vice-village/?pos=1,2&debug=1#test';
async function redirect(latest, href = page, loading = true) {
  const redirects = [];
  let checked = false;
  await runInNewContext(source, {
    URL, location: {href, replace: url => redirects.push(url)},
    document: {readyState: 'interactive', querySelector: () => loading},
    fetch: async (url, opts) => {
      checked = opts.cache === 'no-store' && url.startsWith('version.json?t=');
      if (!latest) throw Error('offline');
      return {ok:true, json:async () => ({version:latest})};
    }
  });
  assert.ok(checked);
  return redirects;
}
assert.deepEqual(await redirect(version), []);
assert.deepEqual(await redirect(null), []);
const next = '124.1-abcdef0';
const target = new URL(page);
target.searchParams.set('v', next);
assert.deepEqual(await redirect(next), [target.href]);
assert.deepEqual(await redirect(next, target.href), []);
assert.deepEqual(await redirect(next, page, false), []);
console.log(version, 'passed current, offline, refresh, loop prevention and late response checks');
