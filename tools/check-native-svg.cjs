// Android PRoot Chromium. Run from any directory:
//   node tools/check-native-svg.cjs baseline /tmp/mera-r9
//   node tools/check-native-svg.cjs native /tmp/mera-svg [http://127.0.0.1:PORT/lab/index.html]
//   node tools/check-native-svg.cjs perf /tmp/mera-svg-perf [source URL]
//   node tools/check-native-svg.cjs visual /tmp/mera-svg-visual [source URL]
//   node tools/check-native-svg.cjs offline /tmp/mera-svg-offline
//   node tools/check-native-svg.cjs touch /tmp/mera-svg-touch
// MERA_QA_COMPARE=/tmp/mera-r9/report.json compares equivalent rAF measurements.
// MERA_QA_MASTER overrides the design master used by the visual suite.
// MERA_QA_SOURCE points the loopback server at a frozen copy of lab/.
// MERA_QA_BUNDLE selects the exact HTML package for offline and perf suites.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { launchChromium } = require('./check-headless-gl.cjs');
const { createServer } = require('node:http');
const { structure, nativeCases, mobileCases } = require('./check-native-svg-suite.cjs');
const { compareVisuals } = require('./check-native-svg-visual.cjs');
const root = path.resolve(__dirname, '..');
const bundle = path.join(root, 'dist/mera-lab.html');
const r9 = path.join(root, 'dist/mera-r9.html');
const viewports = {
  desktop: { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const qualities = ['1.8', '1'];
const shotProbes = { idle: 60, press: 90, tail: 60, rub: 90, fast: 90, dragdown: 120 };
const round = value => Number(value.toFixed(2));
const fileUrl = filename => pathToFileURL(filename).href;
const readDigest = async filename => createHash('sha256').update(await fs.readFile(filename)).digest('hex');

async function open(context, url, params, work) {
  const address = new URL(url);
  for (const [key, value] of Object.entries({ debug: 1, ...params })) address.searchParams.set(key, value);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error' && !/favicon\.ico|Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  page.on('requestfailed', request => errors.push(`${request.failure()?.errorText}: ${request.url()}`));
  page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) errors.push(`${response.status()}: ${response.url()}`); });
  try {
    await page.goto(address.href, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__mera && !document.getElementById('loading'), null, { timeout: 90000 });
    const result = await work(page);
    assert.deepEqual(errors, [], '页面错误和资源请求失败');
    return result;
  } catch (error) {
    if (errors.length) error.message += `\n${errors.join('\n')}`;
    throw error;
  } finally {
    await page.close();
  }
}

async function rafSample(page, mode) {
  return page.evaluate(async mode => {
    const m = window.__mera;
    const canvas = document.getElementById('stage');
    const frame = () => new Promise(requestAnimationFrame);
    const samples = [];
    const measuredMs = 2500;
    m.state.autoPet = mode === 'auto';
    for (let i = 0; i < 10; i++) await frame();
    const start = await frame();
    let previous = start;
    while (previous - start < measuredMs) {
      const now = await frame();
      samples.push(now - previous);
      previous = now;
    }
    return { mode, samples, elapsedMs: previous - start, stage: canvas.localName, hud: document.getElementById('hud')?.textContent };
  }, mode);
}

function summarizeRaf(data) {
  const sorted = [...data.samples].sort((a, b) => a - b);
  const percentile = p => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return {
    ...data,
    elapsedMs: round(data.elapsedMs),
    frames: sorted.length,
    fps: round(sorted.length * 1000 / data.elapsedMs),
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1),
    over33Ms: sorted.filter(ms => ms > 33.5).length,
    over50Ms: sorted.filter(ms => ms > 50).length,
  };
}

async function perfCases(context, url, device, check) {
  for (const quality of qualities) {
    for (const mode of ['idle', 'press', 'auto']) {
      await check(`${device} quality=${quality} ${mode} rAF`, () => open(context, url, { quality }, async page => {
        const select = page.locator('#quality');
        if (await select.inputValue() !== quality) {
          await select.selectOption(quality, { force: true });
          await page.locator('#toast').waitFor({ state: 'hidden', timeout: 2000 }).catch(() => {});
        }
        const input = mode === 'press' ? await makeInput(page, device === 'mobile') : null;
        if (input) await input.down([354, 386]);
        try {
          const result = summarizeRaf(await rafSample(page, mode));
          assert(result.elapsedMs >= 2500 && result.frames > 1, 'rAF sample missing');
          const state = await page.evaluate(() => ({
            active: window.__mera.pointer.active, zone: window.__mera.pointer.zone,
            selected: document.querySelector('#quality').value,
          }));
          assert.equal(state.selected, quality);
          if (mode !== 'idle') assert(state.active && state.zone !== 'none', `手势未进入采样 ${JSON.stringify(state)}`);
          return { ...result, mode, quality, device, input: state };
        } finally { await input?.up(); }
      }));
    }
  }
}

async function shotCases(context, url, device, directory, check, native = false) {
  for (const [probe, steps] of Object.entries(shotProbes)) {
    await check(`${device} ${probe} 定格`, () => open(context, url, { probe, steps, set: 'breathAmp:0' }, async page => {
      await page.screenshot({ path: path.join(directory, `${device}-${probe}.png`), scale: 'css' });
      const state = await page.evaluate(() => {
        const m = window.__mera;
        return { stage: document.getElementById('stage').localName, frozen: m.state.frozen,
          zone: m.pointer.zone, mood: { pout: m.mood.pout, eyes: m.mood.eyes, fast: m.mood.fast, tailAmt: m.mood.tailAmt },
          hud: document.getElementById('hud')?.textContent };
      });
      assert(state.frozen, '探针应定格');
      if (native) assert.equal(state.stage, 'svg');
      if (probe === 'rub') assert(state.mood.pout > 0.5, `rub 未触发 ${JSON.stringify(state)}`);
      if (probe === 'tail') assert(state.mood.tailAmt > 0.1 && state.mood.pout < 0.1);
      if (native && probe === 'fast') assert(state.mood.eyes > 0.7 && state.mood.fast > 0.7);
      return state;
    }));
  }
}

async function makeInput(page, touch) {
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const screenPoints = points => page.evaluate(points => {
    const stage = document.getElementById('stage');
    const box = stage.getBoundingClientRect();
    const m = window.__mera;
    const matrix = stage.querySelector('[data-mera-breath]')?.getScreenCTM();
    return points.map(([x, y]) => {
      if (matrix) {
        const point = new DOMPoint(x, y).matrixTransform(matrix);
        return [point.x, point.y];
      }
      const { s, dpr, tx, ty } = m.cam;
      return [box.left + (x * s + tx) / dpr, box.top + (y * s + ty) / dpr];
    });
  }, points);
  const send = async (type, point) => {
    if (point) {
      const { width, height } = page.viewportSize();
      assert(point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height, `Pointer outside viewport ${point}`);
    }
    if (cdp) {
      const [x, y] = point || [];
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x, y, id: 1 }] : [] });
    } else if (type === 'touchStart') {
      await page.mouse.move(...point);
      await page.mouse.down();
    } else if (type === 'touchMove') {
      await page.mouse.move(...point);
    } else {
      await page.mouse.up();
    }
  };
  return {
    down: async point => send('touchStart', (await screenPoints([point]))[0]),
    move: async point => send('touchMove', (await screenPoints([point]))[0]),
    moveScreen: point => send('touchMove', point),
    up: () => send('touchEnd'),
    burst: async (points, intervalMs) => {
      const pending = [];
      for (const point of await screenPoints(points)) {
        pending.push(send('touchMove', point));
        await new Promise(resolve => setTimeout(resolve, intervalMs));
      }
      await Promise.all(pending);
    },
  };
}

async function runBaseline(directory) {
  const cases = [];
  const check = async (name, run) => {
    try {
      const data = await run();
      cases.push({ name, ok: true, data });
      console.log('PASS', name, data.fps === undefined ? '' : `${data.fps} rAF/s | p95=${data.p95Ms}ms`);
    } catch (error) {
      cases.push({ name, ok: false, error: error.stack });
      console.error('FAIL', name, error.message);
      process.exitCode = 1;
    }
  };
  const browser = await launchChromium();
  try {
    for (const [device, options] of Object.entries(viewports)) {
      const context = await browser.newContext({ ...options, offline: true });
      try { await perfCases(context, fileUrl(r9), device, check); }
      finally { await context.close(); }
    }
    for (const [device, options] of Object.entries(viewports)) {
      const context = await browser.newContext({ ...options, offline: true });
      try { await shotCases(context, fileUrl(r9), device, directory, check); }
      finally { await context.close(); }
    }
  } finally {
    await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify({ suite: 'baseline', browser: browser.version(), sha256: await readDigest(r9), viewports, cases }, null, 2));
    await browser.close();
  }
}

async function serveSource() {
  const base = path.resolve(process.env.MERA_QA_SOURCE || path.join(root, 'lab'));
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = path.resolve(base, '.' + pathname.replace(/^\/lab(?=\/)/, ''));
      if (!file.startsWith(base + path.sep)) return res.writeHead(403).end();
      const body = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/lab/index.html` };
}

async function watchRenderingAPIs(context) {
  await context.addInitScript(() => {
    window.qaContextRequests = [];
    for (const proto of [window.HTMLCanvasElement?.prototype, window.OffscreenCanvas?.prototype]) {
      if (!proto?.getContext) continue;
      const original = proto.getContext;
      proto.getContext = function (kind, ...args) {
        window.qaContextRequests.push(kind);
        return original.call(this, kind, ...args);
      };
    }
  });
}

function comparePerf(baseline, current) {
  const previous = new Map(baseline.cases.filter(item => item.ok && item.data?.fps).map(item => [item.name, item.data]));
  return current.cases.flatMap(item => {
    const before = previous.get(item.name);
    if (!item.ok || !before || !item.data?.fps) return [];
    return [{ name: item.name, previous: before.fps, current: item.data.fps,
      changePct: round((item.data.fps / before.fps - 1) * 100),
      previousP95Ms: before.p95Ms, currentP95Ms: item.data.p95Ms }];
  });
}

async function runNative(suite, directory, supplied) {
  const touchOnly = suite === 'touch';
  const offline = touchOnly || suite === 'offline' || (suite === 'perf' && !!process.env.MERA_QA_BUNDLE);
  const local = !offline && !supplied ? await serveSource() : null;
  const targetBundle = touchOnly ? bundle : path.resolve(process.env.MERA_QA_BUNDLE || bundle);
  const url = offline ? fileUrl(targetBundle) : supplied || local.url;
  const cases = [];
  const testViewports = touchOnly ? { mobile: viewports.mobile } : viewports;
  const report = { suite, url, viewports: testViewports, cases };
  const check = async (name, run) => {
    try {
      const data = await run();
      cases.push({ name, ok: true, data });
      console.log('PASS', name, data?.fps === undefined ? '' : `${data.fps} rAF/s | p95=${data.p95Ms}ms`);
    } catch (error) {
      cases.push({ name, ok: false, error: error.stack });
      console.error('FAIL', name, error.message);
      process.exitCode = 1;
    }
  };
  let browser;
  try {
    browser = await launchChromium();
    report.browser = browser.version();
    if (offline) report.sha256 = await readDigest(targetBundle);
    for (const [device, options] of Object.entries(testViewports)) {
      const context = await browser.newContext({ ...options, offline });
      const folder = path.join(directory, device);
      await fs.mkdir(folder, { recursive: true });
      const named = (name, run) => check(`${device} ${name}`, run);
      const network = [];
      if (!touchOnly) context.on('request', req => { if (/^https?:/.test(req.url())) network.push(req.url()); });
      try {
        if (!touchOnly) await watchRenderingAPIs(context);
        if (touchOnly) {
          await mobileCases(context, url, folder, named, open, makeInput);
        } else if (suite === 'perf') {
          await named('SVG performance entry', () => open(context, url, {}, structure));
          await perfCases(context, url, device, check);
        } else if (suite === 'visual') {
          const master = process.env.MERA_QA_MASTER || path.join(root, 'design/hd/mera-hd.svg');
          report.master = master;
          await named('母版和 r9 同视口视觉板', () => compareVisuals(context, {
            open, source: url, r9: fileUrl(r9), master, folder, device, probes: shotProbes,
          }));
        } else {
          await nativeCases(context, url, folder, named, { open, makeInput, mobile: device === 'mobile' });
          await shotCases(context, url, device, folder, check, true);
          if (offline) await named('file:// 断网无 HTTP 请求', () => assert.deepEqual(network, []));
        }
      } finally {
        await context.close();
      }
    }
    if (suite === 'perf' && process.env.MERA_QA_COMPARE) {
      const reference = JSON.parse(await fs.readFile(process.env.MERA_QA_COMPARE, 'utf8'));
      report.comparison = comparePerf(reference, report);
      assert(report.comparison.length > 0, '对照文件无匹配性能样本');
    }
  } finally {
    await browser?.close();
    if (local) await new Promise(resolve => local.server.close(resolve));
    await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  }
}

async function main() {
  const [suite = 'baseline', destination, supplied] = process.argv.slice(2);
  assert(['baseline', 'native', 'perf', 'visual', 'offline', 'touch'].includes(suite), `未知测试组 ${suite}`);
  const directory = destination ? path.resolve(destination) : await fs.mkdtemp(path.join(os.tmpdir(), 'mera-native-svg-'));
  await fs.mkdir(directory, { recursive: true });
  console.log(directory);
  if (suite === 'baseline') await runBaseline(directory);
  else await runNative(suite, directory, supplied);
}

module.exports = { open, makeInput, serveSource, viewports };

if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
