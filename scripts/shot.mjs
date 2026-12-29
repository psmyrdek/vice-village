#!/usr/bin/env node
// Screenshots and state checks of the running game, through the debug API (window.__vv,
// src/debug/DebugApi.ts). Starts its own Vite server, loads the game in headless Chrome,
// puts it into each scene, saves a PNG and prints the game state. See AGENTS.md.
//
//   node scripts/shot.mjs artifacts/<task>/after.png --pos 455,300,90 --time 15 --no-ui
//   node scripts/shot.mjs artifacts/<task>/ --scenes artifacts/<task>/scenes.json
//   node scripts/shot.mjs --state --vehicle boat            (no picture, state only)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

// The deployed game (GitHub Pages, built from main on every push)
const LIVE_URL = 'https://vicevillage.pl/';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `Usage: node scripts/shot.mjs [out.png | out-dir/] [options]

Scene (all optional; what is not given stays as the game has it):
  --pos x,z[,heading]   place the active mover; heading in degrees, 0 = north (-Z), 90 = west
  --snap                snap --pos to the nearest road (and face along it if no heading)
  --vehicle <v>         car | roadbike | mtb | foot | boat
  --time <h>            hour of day 0..24, pinned
  --weather <w>         clear | cloudy | overcast | lightRain | storm | fog | snow
  --cam x,y,z           fixed camera (world metres); without it the game camera is used
  --look x,y,z          point the fixed camera looks at (default: the mover)
  --fov <deg>           field of view of the fixed camera
  --no-ui               hide the HUD and every other DOM layer: the 3D world only
  --overlay             show the debug read-out (position, surface, fps, draw calls)
  --intro               keep the opening at the level crossing (a scene skips it by default)
  --settle <frames>     frames rendered after streaming finished (default 8)
  --pixel-ratio <n|auto> canvas pixel ratio held for the capture (default: the quality tier's
                        maximum); auto lets the mobile tier's frame-rate governor move it
  --features <spec>     feature switches (src/debug/features.ts), e.g. traffic=0,shadows=0 or
                        all=0,traffic=1 or -grass,-trees; all=1 turns everything back on.
                        Names: FEATURE_DEFS in src/debug/features.ts, or __vv.features() live

Capture:
  --scenes <file.json>  several shots in one page load: [{ "name": "after-aerial", ...scene }]
                        scene keys as above (pos, cam, look as arrays; ui: false); the first
                        argument is then the output directory. A scene inherits the state
                        left by the one before it. "reload": true reloads the page first
                        (same browser profile: saved progress, e.g. Odkrycia and Odcinki,
                        is read back). "eval": "<js>" runs after that scene is applied (before
                        its capture; awaited when it returns a promise), like --eval.
  --loading <file.png>  also capture the loading screen before the game is ready
  --viewport WxH       default 1440x810
  --dpr <n>             device pixel ratio, default 1
  --mobile              phone: 390x844, DPR 2, touch (combine with --viewport 844x390 for landscape)
  --tier <t>            force the render quality tier: mobile | desktop (default: what the
                        emulated device gets, so --mobile renders the mobile tier)
  --eval <js>           expression run in the page after the scene; result goes into the state output
                        (a promise is awaited, without a time limit: long scripted drives work);
                        --eval @file.js reads it from a file
  --wait <ms>           extra wait before the capture (animations, toasts)
  --state               also write the state as <out>.json (always printed)
  --strict              exit nonzero on any reported page problem
  --live                shoot the deployed game (main on GitHub Pages) instead of the local code:
                        the quick way to a "before" frame, with no checkout and no build
  --alloc <ms>          what the running game allocates for this long: MB a second, top functions
  --url <url>           use a server that already runs instead of starting one
  --swiftshader         software WebGL instead of the GPU
  --profile <ms>        after the scene, record a JS CPU profile for <ms> and print where the
                        frame's JavaScript time goes (top functions by self time); with an
                        output path the profile is saved next to it as .cpuprofile
  --cpu <n>             slow the CPU down n times (a phone is roughly 3-4x slower than a desktop)
  --cold-shaders        make every shader new to the browser's and the system's shader caches, as
                        on a player's first visit after a release: without it a second run of
                        the same code never shows the hitches of a first one
  --uncapped            no vsync and no frame-rate limit: fps in the state then shows what a
                        frame really costs on this machine (compare two runs, same viewport)
  --hitches             count long frames from when the scene has settled to the capture
                        (through --eval, --wait, --profile): prints the hitch summary (frame
                        percentiles, hitches by cause, per-system section times, the worst
                        ones) and saves every record to .vv-debug/hitches/ (src/debug/hitches.ts)
  --hitch-threshold <ms> what counts as a hitch (default 50 ms, and 1.8x the recent median)
`;

function parseArgs(argv) {
  const opts = { scene: {} };
  const list = (v) => v.split(',').map(Number);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--pos') opts.scene.pos = list(next());
    else if (a === '--cam') opts.scene.cam = list(next());
    else if (a === '--look') opts.scene.look = list(next());
    else if (a === '--snap') opts.scene.snap = true;
    else if (a === '--vehicle') opts.scene.vehicle = next();
    else if (a === '--time') opts.scene.time = Number(next());
    else if (a === '--weather') opts.scene.weather = next();
    else if (a === '--fov') opts.scene.fov = Number(next());
    else if (a === '--no-ui') opts.scene.ui = false;
    else if (a === '--overlay') opts.scene.overlay = true;
    else if (a === '--intro') opts.scene.intro = true;
    else if (a === '--settle') opts.scene.settleFrames = Number(next());
    else if (a === '--pixel-ratio') { const v = next(); opts.scene.pixelRatio = v === 'auto' ? null : Number(v); }
    else if (a === '--scenes') opts.scenes = next();
    else if (a === '--loading') opts.loading = next();
    else if (a === '--viewport') opts.viewport = next();
    else if (a === '--dpr') opts.dpr = Number(next());
    else if (a === '--mobile') opts.mobile = true;
    else if (a === '--eval') { const v = next(); opts.eval = v.startsWith('@') ? readFileSync(v.slice(1), 'utf8') : v; }
    else if (a === '--wait') opts.wait = Number(next());
    else if (a === '--strict') opts.strict = true;
    else if (a === '--state') opts.state = true;
    else if (a === '--url') opts.url = next();
    else if (a === '--alloc') opts.alloc = Number(next());
    else if (a === '--live') opts.url = LIVE_URL;
    else if (a === '--swiftshader') opts.swiftshader = true;
    else if (a === '--profile') opts.profile = Number(next());
    else if (a === '--cpu') opts.cpu = Number(next());
    else if (a === '--uncapped') opts.uncapped = true;
    else if (a === '--cold-shaders') opts.coldShaders = true;
    else if (a === '--tier') opts.tier = next();
    else if (a === '--features') opts.scene.features = next();
    else if (a === '--hitches') opts.hitches = true;
    else if (a === '--hitch-threshold') { opts.hitches = true; opts.hitchThreshold = Number(next()); }
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a} (see --help)`);
    else if (opts.out === undefined) opts.out = a;
    else throw new Error(`Unexpected argument ${a}`);
  }
  return opts;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  // A Chromium that Playwright downloaded works too
  const pw = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  if (existsSync(pw)) {
    for (const dir of readdirSync(pw).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of [
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-linux/chrome',
      ]) candidates.push(join(pw, dir, rel));
    }
  }
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error('No Chrome found. Set CHROME_PATH to a Chrome or Chromium binary.');
  return found;
}

/** The scene as URL parameters, so a person can open the same view in a browser. */
function sceneQuery(scene) {
  const q = [];
  for (const [key, value] of Object.entries(scene)) {
    if (key === 'pixelRatio' && value === null) { q.push('pixelRatio=auto'); continue; }
    if (key === 'name' || key === 'settleFrames' || value === null) continue;
    q.push(`${key}=${Array.isArray(value) ? value.join(',') : value === true ? 1 : value === false ? 0 : value}`);
  }
  return q.length ? `?${q.join('&')}` : '';
}

/** Top functions of a CDP CPU profile by self time, as "ms  share  function (file:line)". */
function summariseAlloc(profile, ms) {
  const by = new Map();
  let total = 0;
  const walk = (node, path) => {
    const f = node.callFrame;
    const name = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop().split('?')[0]}:${f.lineNumber + 1}`;
    const here = [name, ...path].slice(0, 3);
    if (node.selfSize) {
      const key = here.join(' < ');
      by.set(key, (by.get(key) ?? 0) + node.selfSize);
      total += node.selfSize;
    }
    for (const c of node.children) walk(c, here);
  };
  walk(profile.head, []);
  const rate = (b) => Math.round((b / 1048576 / (ms / 1000)) * 100) / 100;
  return { mbPerSecond: rate(total), top: [...by].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, b]) => `${rate(b)} MB/s ${k}`) };
}

function summariseProfile(profile, top = 30) {
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  let total = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const node = byId.get(profile.samples[i]);
    const dt = (profile.timeDeltas[i] ?? 0) / 1000;
    const f = node.callFrame;
    if (f.functionName === '(idle)' || f.functionName === '(program)') continue;
    const key = `${f.functionName || '(anonymous)'} (${f.url.split('/').pop().split('?')[0]}:${f.lineNumber + 1})`;
    self.set(key, (self.get(key) ?? 0) + dt);
    total += dt;
  }
  return [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([key, ms]) => `${ms.toFixed(0).padStart(6)} ms ${((ms / total) * 100).toFixed(1).padStart(5)}%  ${key}`);
}

/** One local game build can serve multiple independent shot sessions. */
export async function openShotServer() {
  const { createServer } = await import('vite');
  // HMR off: an edit made while a capture runs must not reload the page mid-shot
  const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 5390, strictPort: false, hmr: false } });
  await server.listen();
  return server;
}

export async function openShot(opts = {}) {
  let [width, height] = opts.mobile ? [390, 844] : [1440, 810];
  if (opts.viewport) {
    [width, height] = opts.viewport.split('x').map(Number);
    if (!(width > 0 && height > 0)) throw new Error('--viewport expects WxH, e.g. 1440x810');
  }
  const dpr = opts.dpr ?? (opts.mobile ? 2 : 1);


  let server = null;
  let browser = null;
  const close = async () => {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  };
  try {
    let url = opts.url;
    if (!url) {
      server = await openShotServer();
      url = server.resolvedUrls.local[0];
    }

    browser = await puppeteer.launch({
      executablePath: findChrome(),
      // An --eval may drive a whole run through the debug API: no limit on one call
      protocolTimeout: opts.timeout ?? 0,
      headless: true,
      args: [
        '--no-first-run',
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        ...(opts.swiftshader ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=default']),
        ...(opts.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
        `--window-size=${width},${height}`,
      ],
    });
    const page = await browser.newPage();
    if (opts.coldShaders) {
      await page.evaluateOnNewDocument((salt) => {
        const proto = WebGL2RenderingContext.prototype;
        const source = proto.shaderSource;
        // Never true, but the compiler cannot know: the code differs in every run
        proto.shaderSource = function (shader, src) {
          const at = src.lastIndexOf('void main() {');
          if (at >= 0 && src.startsWith('#version 300 es')) {
            const vertex = this.getShaderParameter(shader, this.SHADER_TYPE) === this.VERTEX_SHADER;
            const line = vertex
              ? `if ( gl_VertexID < -${salt} ) { gl_Position = vec4( ${salt}.0 ); return; }`
              : /gl_FragColor/.test(src) ? `if ( gl_FragCoord.x < -${salt}.0 ) { gl_FragColor = vec4( ${salt}.0 ); return; }` : '';
            src = src.slice(0, at + 13) + line + src.slice(at + 13);
          }
          return source.call(this, shader, src);
        };
      }, 100000 + (Date.now() % 800000));
    }
    await page.setViewport({ width, height, deviceScaleFactor: dpr, isMobile: !!opts.mobile, hasTouch: !!opts.mobile });
    if (opts.mobile) {
      await page.setUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      );
    }

    const cdp = opts.cpu || opts.profile || opts.alloc ? await page.createCDPSession() : null;
    if (opts.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.cpu });

    const problems = [];
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      // Failed requests are reported with their URL by the response handler below
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) problems.push(`console.error: ${msg.text()}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) problems.push(`HTTP ${res.status()}: ${res.url()}`);
    });

    const pageUrl = new URL(url);
    pageUrl.searchParams.set('debug', '1'); // a production build exposes __vv only when asked
    if (opts.fresh) pageUrl.searchParams.set('intro', '0'); // Ignore saved sessions on worker reloads.
    if (opts.tier) pageUrl.searchParams.set('tier', opts.tier);
    await opts.beforeNavigate?.(page); // Test fixtures may intercept requests before the first navigation.
    await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (opts.loading) {
      const path = resolve(opts.loading);
      mkdirSync(dirname(path), { recursive: true });
      await page.waitForSelector('#loading-screen:not(.done)', { visible: true, timeout: 5000 });
      await page.screenshot({ path, type: 'png' });
    }
    // Ready, failed, or the game finished loading without a debug API (a build from before it existed)
    const waitReady = async () => {
      const boot = await page.waitForFunction(
        () => document.querySelector('#vv-crash pre')?.textContent || (window.__vv?.ready ? 'ready' : window.__vv?.error ? `error: ${window.__vv.error}` : !window.__vv && !document.getElementById('loading-screen') ? 'no-api' : false),
        { timeout: 180000, polling: 100 }
      );
      const bootState = await boot.jsonValue();
      if (bootState === 'no-api') throw new Error(`${url} runs a build without the debug API (window.__vv); it is deployed with the next push to main`);
      if (bootState !== 'ready') throw new Error(bootState);
    };
    await waitReady();
    if (!opts.quiet) console.error("Boot ms", Math.round(await page.evaluate(() => performance.now())));

    return { page, waitReady, cdp, problems, url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return 0;
  }

  let scenes;
  if (opts.scenes) {
    scenes = JSON.parse(readFileSync(opts.scenes, 'utf8'));
    if (!Array.isArray(scenes) || scenes.some((s) => !s.name)) throw new Error('--scenes: expected an array of scenes, each with a "name"');
    if (!opts.out) throw new Error('--scenes needs an output directory as the first argument');
    scenes = scenes.map((s) => ({ ...opts.scene, ...s }));
  } else {
    scenes = [{ ...opts.scene }];
    if (!opts.out && !opts.state) throw new Error('Give an output PNG path, or --state for the state alone (see --help)');
  }
  const outPath = (scene) => (opts.scenes ? join(opts.out, `${scene.name}.png`) : opts.out);

  const t0 = Date.now();
  let failed = false;
  let session;
  try {
    session = await openShot(opts);
    const { page, waitReady, cdp, problems, url } = session;
    const results = [];
    for (const scene of scenes) {
      const { name, reload, eval: sceneEval, ...sceneArgs } = scene;
      if (reload) {
        // Same browser profile, fresh page: what the game saved (localStorage) is loaded again
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
        await waitReady();
      }
      const state = await page.evaluate((s) => window.__vv.apply(s), sceneArgs);
      const result = { name: name ?? null, state };
      if (opts.hitches) await page.evaluate((th) => window.__vv.hitches({ reset: true, ...(th ? { threshold: th } : {}) }), opts.hitchThreshold ?? null);
      if (sceneEval) result.sceneEval = await page.evaluate(sceneEval);
      if (opts.eval) result.eval = await page.evaluate(opts.eval);
      if (opts.profile) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
        await cdp.send('Profiler.start');
        await new Promise((r) => setTimeout(r, opts.profile));
        const { profile } = await cdp.send('Profiler.stop');
        result.profile = summariseProfile(profile);
        result.state = await page.evaluate(() => window.__vv.state());
        if (opts.out) {
          const file = resolve(outPath(scene)).replace(/\.png$/i, '') + '.cpuprofile';
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, JSON.stringify(profile));
        }
      }
      if (opts.alloc) {
        // What the running game allocates (garbage included), by function
        await cdp.send('HeapProfiler.enable');
        await cdp.send('HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
        await new Promise((r) => setTimeout(r, opts.alloc));
        const { profile } = await cdp.send('HeapProfiler.stopSampling');
        result.alloc = summariseAlloc(profile, opts.alloc);
      }
      if (opts.wait) {
        await new Promise((r) => setTimeout(r, opts.wait));
        // fps and frame time of the steady state, not of the frames that streamed the scene in
        result.state = await page.evaluate(() => window.__vv.state());
      }
      if (opts.hitches) {
        result.hitches = await page.evaluate(() => window.__vv.hitches({ top: 15 }));
        result.hitchFile = await page.evaluate((label) => window.__vv.saveHitches(label), name ?? 'shot');
      }
      if (opts.out) {
        const file = resolve(outPath(scene));
        mkdirSync(dirname(file), { recursive: true });
        await page.screenshot({ path: file, type: 'png' });
        result.file = file;
        if (opts.state) writeFileSync(file.replace(/\.png$/i, '') + '.json', JSON.stringify({ scene: sceneArgs, state, eval: result.eval ?? result.sceneEval, hitches: result.hitches }, null, 2) + '\n');
      }
      result.url = `${url.split('?')[0]}${sceneQuery(sceneArgs)}`;
      results.push(result);

      const cam = sceneArgs.cam;
      if (cam && Math.hypot(cam[0] - state.pos[0], cam[2] - state.pos[2]) > 800) {
        problems.push(`scene "${name ?? 'default'}": the camera is over 800 m from the mover. The world streams around the mover, so set pos near what you shoot.`);
      }
    }

    console.log(JSON.stringify(opts.scenes ? results : results[0], null, 2));
    if (opts.hitches) {
      for (const r of results) {
        const h = r.hitches;
        if (!h) continue;
        console.error(`\nHitches${r.name ? ` (${r.name})` : ''}: ${h.hitches} in ${h.frames} frames / ${h.seconds} s; frame ms p50 ${h.frameMs.p50} p90 ${h.frameMs.p90} p99 ${h.frameMs.p99} max ${h.frameMs.max}; over 50 ms ${h.over['50ms']}, over 100 ms ${h.over['100ms']}`);
        for (const [cause, c] of Object.entries(h.byCause)) console.error(`  ${cause.padEnd(22)} ${String(c.count).padStart(4)}x  total ${c.totalMs} ms  max ${c.maxMs} ms`);
        console.error(`  sections (avg / max ms per frame): ${h.sections.slice(0, 10).map((s) => `${s.name} ${s.avgMs}/${s.maxMs}`).join(', ')}`);
        for (const w of h.worst.slice(0, 8)) console.error(`  - ${w}`);
        if (r.hitchFile?.file) console.error(`  saved: ${r.hitchFile.file}`);
      }
    }
    console.error(`${results.length} scene(s) in ${((Date.now() - t0) / 1000).toFixed(1)} s from ${url}`);
    if (problems.length) {
      if (opts.strict) failed = true;
      console.error(`\n${problems.length} problem(s) reported by the page:`);
      for (const p of [...new Set(problems)]) console.error(`  - ${p}`);
    }
  } catch (err) {
    failed = true;
    console.error(`shot.mjs failed: ${err.message}`);
  } finally {
    await session?.close();
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`shot.mjs failed: ${err.message}`);
    process.exit(1);
  }
);
