#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { PNG } = require('/opt/dsha-headless-153-pw163/node_modules/playwright-core/lib/utilsBundle.js');
const { launchChromium } = require('./check-headless-gl.cjs');
const { viewports } = require('./check-native-svg.cjs');

const repo = path.resolve(__dirname, '..');
const modes = ['bundle', 'generate', 'svg', 'auto', 'skip', 'failure'];
const timeout = 90000;
const guardTime = 500;

function checkBundle(bytes) {
  const html = bytes.toString('utf8');
  assert(bytes.length < 2 * 1024 ** 2, `HTML ${bytes.length} bytes exceeds 2 MiB`);
  assert(!/data:image\/png|iVBORw0KGgo/i.test(html), 'HTML embeds PNG bytes');
  const assets = JSON.parse(html.match(/<script\b(?=[^>]*\bid=["']mera-assets["'])[^>]*>([\s\S]+?)<\/script>/i)?.[1] ?? '{}');
  assert(!Object.keys(assets).some(key => /\.png$/i.test(key)), 'HTML asset map still contains PNG entries');
  const staticManifest = JSON.parse(assets['assets/gpu/manifest.json']);
  const atlas = JSON.parse(assets['assets/expression/atlas.json']);
  const slots = new Set([atlas.tracks.face, atlas.tracks.eyes].flatMap(track => track.frames.map(({page, rect}) => `${page}:${rect}`)));
  const expectedTotal = Object.keys(staticManifest.parts).length + Object.keys(atlas.parts).length + slots.size + 1;
  return { bytes: bytes.length, expectedTotal, staticManifest, atlas };
}

// Runs before application JS, only for this diagnostic suite. No context or
// draw is replaced. Weak references avoid retaining temporary canvases.
function observeLoading(mode) {
  const q = window.qaGeneration = { progress: [], frames: [], touch: [], svgDecodes: 0, pngDecodes: 0, failureInjected: 0, peakCanvasBytes: 0 };
  const svgUrls = new Set();
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = function (blob) {
    const url = Reflect.apply(create, URL, [blob]);
    if (blob?.type?.startsWith('image/svg+xml')) svgUrls.add(url);
    return url;
  };
  URL.revokeObjectURL = function (url) {
    svgUrls.delete(url);
    return Reflect.apply(revoke, URL, [url]);
  };
  const canvases = [];
  const known = new WeakSet();
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const context = Reflect.apply(getContext, this, args);
    if (args[0] === '2d' && context && !known.has(this)) {
      known.add(this);
      canvases.push(new WeakRef(this));
    }
    return context;
  };
  const tally = () => canvases.reduce((total, ref) => {
    const canvas = ref.deref();
    return total + (canvas ? canvas.width * canvas.height * 4 : 0);
  }, 0);
  const decode = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = function (...args) {
    const source = this.src;
    if (/^data:image\/png[;,]/i.test(source)) q.pngDecodes++;
    if (svgUrls.has(source) || /^data:image\/svg\+xml[;,]/i.test(source)) {
      q.svgDecodes++;
      if (mode === 'failure' && !q.failureInjected && document.querySelector('#assetLoadingBar[value]') &&
          !document.getElementById('assetLoading').hidden) {
        q.failureInjected++;
        return Promise.reject(new Error('QA_COLOR_TEXTURE_DECODE_FAILURE'));
      }
    }
    return Reflect.apply(decode, this, args);
  };
  function progress() {
    const bar = document.getElementById('assetLoadingBar');
    const overlay = document.getElementById('assetLoading');
    if (!bar || !overlay) return;
    const value = bar.hasAttribute('value') ? bar.value : null;
    const sample = { t: performance.now(), visible: !overlay.hidden, value, max: value === null ? null : bar.max,
      phase: document.getElementById('assetLoadingPhase')?.textContent ?? '',
      count: document.getElementById('assetLoadingCount')?.textContent ?? '' };
    const last = q.progress.at(-1);
    if (!last || ['visible', 'value', 'max', 'phase', 'count'].some(key => sample[key] !== last[key])) q.progress.push(sample);
  }
  new MutationObserver(progress).observe(document, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['hidden', 'value', 'max'] });
  document.addEventListener('pointerdown', event => {
    if (!document.getElementById('assetLoading')?.hidden) {
      const sample = { trusted: event.isTrusted, type: event.pointerType, target: event.target.id, active: null };
      queueMicrotask(() => { sample.active = window.__mera?.pointer.active ?? null; q.touch.push(sample); });
    }
  }, true);
  requestAnimationFrame(function tick() {
    const m = window.__mera;
    const loading = document.getElementById('assetLoading');
    if (m && loading && !loading.hidden) {
      q.frames.push({ physics: m.state.t, active: m.pointer.active, idle: !m.state.autoPet });
      q.peakCanvasBytes = Math.max(q.peakCanvasBytes, tally());
    }
    requestAnimationFrame(tick);
  });
}

function checkProgress(progress, expectedTotal) {
  const entries = progress.filter(s => s.visible && s.value !== null);
  assert(entries.length >= 3, '未观测到有效确定进度');
  assert(entries.every((s, i) => s.max === expectedTotal && Number.isInteger(s.value) && s.value >= 0 && s.value <= s.max && (!i || s.value >= entries[i - 1].value)), '进度回退或与清单总数不符');
  assert.equal(entries[0].value, 0);
  assert.equal(entries.at(-1).value, expectedTotal);
  assert(/100%/.test(entries.at(-1).count), '未显示 100%');
  const show = progress.find(s => s.visible);
  const hide = progress.find(s => !s.visible && s.t >= entries.at(-1).t);
  assert(hide, '100% 后未退出遮罩');
  return { loadingOverlayMs: hide.t - show.t, determinateMs: entries.at(-1).t - entries[0].t, observedValues: entries.map(s => s.value) };
}

function comparePixels(a, b) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let covered = 0, intersection = 0, absoluteAlpha = 0, alphaChanged = 0, premul = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const x = a.data[i + 3], y = b.data[i + 3];
    if (x !== y) alphaChanged++;
    absoluteAlpha += Math.abs(x - y);
    if (x > 24 && y > 24) intersection++;
    if (x > 24 || y > 24) {
      covered++;
      for (let c = 0; c < 3; c++) premul += Math.abs(a.data[i + c] * x - b.data[i + c] * y) / 255;
    }
  }
  assert(covered > 0);
  return { iou: intersection / covered, meanAlpha: absoluteAlpha / (a.width * a.height), alphaChanged, meanPremultipliedRgb: premul / (3 * covered) };
}

async function collectTextures(page, bundle, output) {
  const textures = [];
  for (const [id, entry] of Object.entries(bundle.staticManifest.parts)) {
    const generated = await page.evaluate(id => {
      const asset = window.__mera.scene.items.find(item => item.id === id)?.part.gpu;
      if (!(asset?.image instanceof HTMLCanvasElement)) throw new Error(`Missing generated canvas ${id}`);
      return { bounds: asset.bounds, png: asset.image.toDataURL('image/png') };
    }, id);
    assert.deepEqual(generated.bounds, entry.bounds, `${id} crop world bounds`);
    const bytes = Buffer.from(generated.png.split(',')[1], 'base64');
    await fs.writeFile(path.join(output, `generated-${id}.png`), bytes);
    const baseline = await fs.readFile(path.join(repo, 'lab/assets/gpu', entry.file));
    const metrics = comparePixels(PNG.sync.read(bytes), PNG.sync.read(baseline));
    assert(metrics.iou >= 0.99 && metrics.meanAlpha <= 1 && metrics.meanPremultipliedRgb <= 2, `${id}: ${JSON.stringify(metrics)}`);
    textures.push({ id, ...metrics });
  }
  return textures;
}

async function loadingDismissed(page, renderer) {
  await page.waitForFunction(renderer => window.__mera?.scene && document.getElementById('assetLoading')?.hidden &&
    window.__mera.activeRenderer === renderer, renderer, { timeout });
}

async function assertInteractive(page) {
  assert(await page.evaluate(() => ['rendererChoice', 'btnAuto'].every(id => {
    const node = document.getElementById(id);
    return node && !node.closest('[inert]') && !node.disabled;
  })), '遮罩关闭后操作仍被禁止');
}

async function generateCase(page, bundle, output) {
  await page.waitForFunction(() => window.__mera?.scene && !document.getElementById('assetLoading')?.hidden, null, { timeout });
  // Use browser input outside the modal's panel, never the skip action.
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 16, y: 170, id: 1 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
  await loadingDismissed(page, 'gpu');
  const initial = await page.evaluate(() => ({ q: window.qaGeneration, diagnostics: { ...window.__mera.gpuRenderer.diagnostics }, loading: window.__mera.assetLoadState,
    atlas: window.__mera.gpuAtlasSizes, parts: window.__mera.scene.items.map(({id, part}) => ({ id, w: part.gpu?.image?.width, h: part.gpu?.image?.height })) }));
  const { q, diagnostics, loading } = initial;
  assert.equal(loading.generationCount, 1);
  assert.equal(loading.done, bundle.expectedTotal);
  assert.equal(loading.total, bundle.expectedTotal);
  assert(loading.durationMs > 0);
  assert.deepEqual(initial.atlas, bundle.atlas.pages.map(({width, height}) => ({width, height})));
  const timing = checkProgress(q.progress, bundle.expectedTotal);
  assert(q.frames.length > 1 && q.frames.every(frame => frame.physics === q.frames[0].physics && !frame.active && frame.idle), '遮罩期间模拟未暂停或收到输入');
  assert(q.touch.some(e => e.trusted && e.type === 'touch' && e.active === false), '未观测到被遮罩挡住的可信触控');
  assert(diagnostics.ready && !diagnostics.error);
  assert(q.svgDecodes > 0 && q.pngDecodes === 0);
  await assertInteractive(page);
  const textures = await collectTextures(page, bundle, output);
  const partRgbaBytes = initial.parts.reduce((sum, {w, h}) => {
    assert(w > 0 && h > 0);
    return sum + w * h * 4;
  }, 0);
  const atlasRgbaBytes = initial.atlas.reduce((sum, {width, height}) => sum + width * height * 4, 0);
  await page.evaluate(() => {
    const canvas = document.getElementById('gpuStage');
    const gl = canvas.getContext('webgl2');
    window.qaRestore = { canvas, extension: gl.getExtension('WEBGL_lose_context'), generationImages: window.__mera.scene.items.map(item => item.part.gpu?.image) };
    window.qaRestore.extension.loseContext();
  });
  await page.waitForFunction(() => window.__mera.gpuRenderer?.diagnostics.contextLost && window.__mera.activeRenderer === 'svg', null, { timeout });
  await page.evaluate(() => window.qaRestore.extension.restoreContext());
  await page.waitForFunction(() => window.__mera.activeRenderer === 'gpu' && window.__mera.gpuRenderer.diagnostics.restoreCount > 0, null, { timeout });
  const after = await page.evaluate(() => ({
    diagnostics: { ...window.__mera.gpuRenderer.diagnostics },
    svgDecodes: window.qaGeneration.svgDecodes, pngDecodes: window.qaGeneration.pngDecodes,
    generationCount: window.__mera.assetLoadState.generationCount,
    sameCanvas: document.getElementById('gpuStage') === window.qaRestore.canvas,
    sameImages: window.__mera.scene.items.every((item, index) => item.part.gpu?.image === window.qaRestore.generationImages[index]),
  }));
  assert(after.sameCanvas && after.sameImages);
  assert.equal(after.generationCount, loading.generationCount, '恢复时重生成纹理');
  assert.equal(after.svgDecodes, q.svgDecodes, '恢复时重复解码 SVG');
  assert.equal(after.pngDecodes, 0);
  assert(after.diagnostics.ready && !after.diagnostics.error);
  return { timing, loading, diagnostics, monitor: q, textures, restored: after, canvasAccounting: {
    partRgbaBytes, atlasRgbaBytes, finalEstimatedRgbaBytes: partRgbaBytes + atlasRgbaBytes,
    sampledPeak2dCanvasRgbaBytes: q.peakCanvasBytes,
    method: 'Width × height × 4: actual part and atlas canvases; peak sampled from observed live/GC-pending 2D canvas references, not memory or GPU VRAM.',
  } };
}

async function fallbackCase(page, mode) {
  if (mode === 'skip') {
    const button = page.locator('#btnSkipGPU');
    await button.waitFor({ state: 'visible', timeout });
    await button.click({ timeout: 10000 });
  }
  await loadingDismissed(page, 'svg');
  if (mode === 'auto') await page.waitForFunction(() => window.__mera.gpuRenderer?.diagnostics.softwareHint, null, { timeout });
  if (mode === 'failure') {
    await page.waitForFunction(() => window.qaGeneration.failureInjected === 1 && document.getElementById('assetLoading').hidden, null, { timeout });
  }
  await assertInteractive(page);
  // Detect publication/restarts after cancellation and overlapping async work.
  const current = () => page.evaluate(() => ({
    q: window.qaGeneration, diagnostics: window.__mera.gpuRenderer?.diagnostics,
    loaded: window.__mera.scene.items.filter(item => item.part.gpu?.image).map(item => item.id),
    active: window.__mera.activeRenderer, status: document.getElementById('rendererStatus')?.textContent,
    loading: window.__mera.assetLoadState,
    hidden: document.getElementById('assetLoading').hidden,
  }));
  const before = await current();
  await page.waitForTimeout(guardTime);
  const after = await current();
  assert(after.hidden && after.active === 'svg');
  assert.deepEqual(after.loaded, []);
  assert.equal(after.q.pngDecodes, 0);
  if (mode === 'svg' || mode === 'auto') {
    assert.equal(after.loading.generationCount, 0, 'SVG/software 模式启动了生成任务');
    assert.equal(after.q.svgDecodes, 0, 'SVG/software 模式仍生成纹理');
    assert(!after.q.progress.some(point => point.value !== null), 'SVG/software 模式出现纹理生成进度');
  } else {
    assert(after.q.progress.some(point => point.visible), '未观测到加载遮罩');
    assert(!after.q.progress.some(point => point.visible && point.value === point.max && point.value !== null), '退出前不应完成上传');
    assert(after.q.svgDecodes <= before.q.svgDecodes + 1, '取消后仍持续生成');
  }
  if (mode === 'auto') assert.match(after.status, /软件.*SVG/);
  if (mode === 'failure') assert.match(after.status, /失败|不可用|回退/);
  return after;
}

async function runCase(browser, mode, url, bundle, output) {
  const context = await browser.newContext({ ...viewports.mobile, offline: true });
  try {
    const page = await context.newPage();
    const requests = [], errors = [], warnings = [];
    page.on('request', request => { if (/^https?:/i.test(request.url()) || /\.png(?:[?#]|$)/i.test(request.url())) requests.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'warning' || message.type() === 'error') warnings.push(message.text()); });
    await page.addInitScript(observeLoading, mode);
    const address = new URL(url);
    address.searchParams.set('debug', '1');
    address.searchParams.set('renderer', ['auto', 'svg'].includes(mode) ? mode : 'gpu');
    try {
      await page.goto(address.href, { waitUntil: 'domcontentloaded', timeout });
      const data = mode === 'generate' ? await generateCase(page, bundle, output) : await fallbackCase(page, mode);
      assert.deepEqual(requests, [], 'file:// 请求 HTTP 或下载 PNG');
      assert.deepEqual(errors, [], '未处理的页面异常');
      return { ...data, httpRequests: 0, pngRequests: 0, warnings };
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({ monitor: window.qaGeneration, status: document.getElementById('rendererStatus')?.textContent,
        active: window.__mera?.activeRenderer, gl: window.__mera?.gpuRenderer?.diagnostics })).catch(() => null);
      await fs.writeFile(path.join(output, `${mode}-diagnostic.json`), JSON.stringify({ diagnostic, requests, errors, warnings }, null, 2));
      throw error;
    }
  } finally { await context.close(); }
}

async function main() {
  const [output, ...requested] = process.argv.slice(2);
  if (!output || output === '--help') {
    console.log('node tools/check-runtime-generation.cjs <输出目录> [bundle generate svg auto skip failure]');
    console.log('MERA_QA_BUNDLE 指定离线 HTML；bundle 只读检查，不打开 Chromium。');
    if (!output) process.exitCode = 1;
    return;
  }
  const cases = requested.length ? [...new Set(requested)] : modes;
  assert(cases.every(mode => modes.includes(mode)), '未知生成用例');
  const filename = path.resolve(process.env.MERA_QA_BUNDLE || path.join(repo, 'dist/mera-lab.html'));
  const bytes = await fs.readFile(filename);
  const sha256 = input => createHash('sha256').update(input).digest('hex');
  const report = { bundle: filename, sha256: sha256(bytes), viewport: viewports.mobile, cases: [] };
  await fs.mkdir(output, { recursive: true });
  let browser;
  try {
    const metadata = checkBundle(bytes);
    report.bytes = metadata.bytes;
    report.expectedTotal = metadata.expectedTotal;
    if (cases.includes('bundle')) {
      report.cases.push({ mode: 'bundle', ok: true });
      console.log('PASS bundle', report.bytes, 'bytes', 'sha256', report.sha256);
    }
    for (const mode of cases.filter(mode => mode !== 'bundle')) {
      try {
        browser ??= await launchChromium();
        report.browser = browser.version();
        const data = await runCase(browser, mode, pathToFileURL(filename).href, metadata, output);
        report.cases.push({ mode, ok: true, data });
        console.log('PASS', mode);
      } catch (error) {
        report.cases.push({ mode, ok: false, error: error.stack });
        console.error('FAIL', mode, error.message);
        process.exitCode = 1;
      }
    }
    assert.equal(sha256(await fs.readFile(filename)), report.sha256, '测试期间离线包变化');
  } catch (error) {
    report.error = error.stack;
    throw error;
  } finally {
    try { if (browser) await browser.close(); }
    finally { await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); }
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
