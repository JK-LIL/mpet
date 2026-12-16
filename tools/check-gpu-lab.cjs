#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { Module, createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PNG } = require('/opt/dsha-headless-153-pw163/node_modules/playwright-core/lib/utilsBundle.js');
const { launchChromium } = require('./check-headless-gl.cjs');
const { viewports } = require('./check-native-svg.cjs');

const bundle = () => path.resolve(process.env.MERA_QA_BUNDLE || path.join(__dirname, '../dist/mera-lab.html'));
const modes = ['idle', 'auto', 'slow', 'fast', 'tail'];
const renderers = ['gpu', 'svg'];
const round = value => Number(value.toFixed(3));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = (file, data) => fs.writeFile(file, JSON.stringify(data, null, 2) + '\n');

// Serialized into Playwright's page context. Use the shared camera and breath
// transform so the SVG and canvas tests dispatch the same world-space touches.
function worldToScreen([x, y]) {
  const m = window.__mera;
  const { cw, ch, tx, ty, s } = m.cam;
  const rect = document.querySelector('.wrap').getBoundingClientRect();
  const b = m.scene.body.part.bounds;
  const pivotX = b.x + b.w * 0.5;
  const pivotY = b.y + b.h * 0.62;
  const breath = 1 + Math.sin(m.state.t * Math.PI * 2 * m.P.breathSpeed) * m.P.breathAmp;
  return [rect.left + (tx + s * (pivotX + (x - pivotX) * breath)) * rect.width / cw,
    rect.top + (ty + s * (pivotY + (y - pivotY) * breath)) * rect.height / ch];
}

function blockWebGL() {
  window.qaBlockedGl = [];
  for (const proto of [HTMLCanvasElement.prototype, window.OffscreenCanvas?.prototype]) {
    if (!proto?.getContext) continue;
    const original = proto.getContext;
    proto.getContext = function (kind, ...args) {
      if (/^(webgl2?|experimental-webgl)$/.test(kind)) {
        window.qaBlockedGl.push({ id: this.id ?? null, kind, available: false });
        return null;
      }
      return Reflect.apply(original, this, [kind, ...args]);
    };
  }
}

// Installed only on the auto-policy page, before any application code. The
// offline GPU loader decodes embedded PNGs through HTMLImageElement.decode().
function countPngDecodes() {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
  const decode = descriptor.value;
  window.qaPngDecodes = 0;
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { ...descriptor, value: function (...args) {
    if (/^data:image\/png[;,]/i.test(this.currentSrc || this.src)) window.qaPngDecodes++;
    return Reflect.apply(decode, this, args);
  } });
}

function readGlState() {
  const shown = node => !!node && node.isConnected && !node.hidden && getComputedStyle(node).display !== 'none' &&
    getComputedStyle(node).visibility !== 'hidden' && getComputedStyle(node).opacity !== '0' && node.getBoundingClientRect().width > 0;
  const svg = shown(document.getElementById('stage'));
  const canvas = document.getElementById('gpuStage');
  const app = window.__mera;
  const diagnostics = app?.gpuRenderer ? { ...app.gpuRenderer.diagnostics } : null;
  // Only query a context that the app already initialized. In explicit SVG
  // mode, getContext itself would create a context and alter the test.
  const gl = diagnostics && canvas ? canvas.getContext('webgl2') : null;
  const visible = shown(canvas);
  const context = gl ? { id: canvas.id, kind: 'webgl2', visible, lost: gl.isContextLost(),
    width: gl.drawingBufferWidth, height: gl.drawingBufferHeight } : null;
  const errors = [];
  if (context && !context.lost) {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    context.vendor = gl.getParameter(gl.VENDOR);
    context.renderer = gl.getParameter(gl.RENDERER);
    context.version = gl.getParameter(gl.VERSION);
    context.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    context.unmaskedVendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null;
    context.unmaskedRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null;
    context.attributes = gl.getContextAttributes();
    for (let err; errors.length < 16 && (err = gl.getError()) !== gl.NO_ERROR;) errors.push(`0x${err.toString(16)}`);
  }
  return { svg, canvas: Boolean(canvas), canvasVisible: visible, contexts: context ? [context] : [],
    gpu: Boolean(context && visible && !context.lost), requests: window.qaBlockedGl ?? [],
    events: window.qaGpuLoss?.events ?? [], errors, app: app?.activeRenderer ?? null, diagnostics };
}

function verifyBackend(state, expected) {
  assert.deepEqual([state.gpu, state.svg, state.app], expected === 'gpu' ? [true, false, 'gpu'] : [false, true, 'svg'], JSON.stringify(state));
  assert(state.canvas && state.canvasVisible === (expected === 'gpu'), 'GPU canvas missing or incorrectly shown');
  assert.deepEqual(state.errors, [], 'WebGL errors');
  if (expected === 'gpu') {
    const gl = state.contexts.find(c => c.visible && !c.lost);
    assert(gl && gl.kind === 'webgl2');
    assert(gl.width > 0 && gl.height > 0);
    assert(state.diagnostics?.ready && !state.diagnostics.error, JSON.stringify(state.diagnostics));
    assert.equal(state.diagnostics.maxTextureSize, gl.maxTextureSize);
    assert.equal(state.diagnostics.unmaskedRenderer, gl.unmaskedRenderer);
    assert.deepEqual(state.diagnostics.svgFallbackParts, [], '有部件在运行时从 SVG 临时生成纹理');
  }
}

function addressOf(url, params) {
  const address = new URL(url);
  for (const [key, value] of Object.entries({ debug: 1, ...params })) address.searchParams.set(key, value);
  return address.href;
}

async function waitForGpu(page) {
  try {
    await page.waitForFunction(() => (window.__mera.activeRenderer === 'gpu' && !window.__mera.assetLoading) ||
      window.__mera.gpuRenderer?.diagnostics.error || window.__mera.assetLoadState?.error,
    null, { timeout: 90000 });
  } catch (error) {
    const startup = await page.evaluate(() => ({ active: window.__mera?.activeRenderer,
      status: document.getElementById('rendererStatus')?.textContent,
      diagnostics: window.__mera?.gpuRenderer?.diagnostics, requests: window.qaBlockedGl }));
    error.message += `\nGPU startup: ${JSON.stringify(startup)}`;
    throw error;
  }
}

async function usingPage(context, url, params, run, { expectGpu = params.renderer === 'gpu', initScript } = {}) {
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  const warnings = [];
  page.on('request', request => { if (/^https?:/i.test(request.url())) requests.push(request.url()); });
  page.on('requestfailed', request => errors.push(`${request.failure()?.errorText}: ${request.url()}`));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', event => {
    if (event.type() === 'error') errors.push(event.text());
    if (event.type() === 'warning') warnings.push(event.text());
  });
  try {
    if (initScript) await page.addInitScript(initScript);
    await page.goto(addressOf(url, params), { waitUntil: 'load', timeout: 45000 });
    await page.waitForFunction(() => window.__mera?.scene && !document.getElementById('loading'), null, { timeout: 45000 });
    assert.equal(await page.evaluate(() => location.protocol), 'file:');
    if (expectGpu) await waitForGpu(page);
    const data = await run(page);
    assert.deepEqual(requests, [], '离线 HTTP 请求');
    assert.deepEqual(errors, [], '页面或资源错误');
    return { ...data, httpRequests: requests.length, warnings };
  } catch (error) {
    if (requests.length || errors.length) error.message += `\nHTTP: ${requests.join(', ')}\n页面: ${errors.join(' / ')}`;
    throw error;
  } finally {
    await page.close();
  }
}

async function browserInfo(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { gpu, modelName, modelVersion } = await session.send('SystemInfo.getInfo');
    return { devices: gpu.devices, featureStatus: gpu.featureStatus, auxAttributes: gpu.auxAttributes, modelName, modelVersion };
  } finally {
    await session.detach();
  }
}

function classifyGl(contexts, system) {
  const channel = contexts.find(c => c.visible)?.unmaskedRenderer || system.auxAttributes?.glRenderer || null;
  const names = [channel, system.auxAttributes?.glImplementationParts, ...system.devices.map(d => d.deviceString)].filter(Boolean).join(' ');
  return { actualRenderer: channel, software: /swiftshader|llvmpipe|softpipe|software raster|lavapipe/i.test(names) ? true : null,
    environment: 'Chromium headless in Android PRoot, emulated mobile viewport, rAF callbacks' };
}

function textureChecks(html) {
  const match = html.match(/<script\b(?=[^>]*\bid=["']mera-assets["'])[^>]*>([\s\S]+?)<\/script>/i);
  assert(match, '找不到内联资源表');
  const assets = JSON.parse(match[1]);
  const manifestEntry = Object.entries(assets).find(([name]) => /(?:^|\/)gpu\/manifest\.json$/.test(name));
  assert(manifestEntry, '缺少 GPU 贴图清单');
  const [manifestPath, raw] = manifestEntry;
  const manifest = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const expected = ['shadow', 'tail', 'haunches', 'ears', 'body', 'chest-ruff', 'limbs', 'ahoge', 'hair-wings', 'hair-locks'];
  assert(manifest.padding >= 1);
  return expected.map(id => {
    const part = manifest.parts[id];
    assert(part && part.file, `缺少 ${id} 贴图`);
    const key = path.posix.join(path.posix.dirname(manifestPath), part.file);
    const entry = assets[key];
    const encoded = typeof entry === 'string' ? entry : entry?.base64 ?? entry?.data;
    // Runtime-generation bundles retain the manifest but not the PNGs. The
    // authored PNGs remain a QA baseline; the browser never loads these files.
    const bytes = encoded ? Buffer.from(encoded.replace(/^data:image\/png;base64,/, ''), 'base64')
      : readFileSync(path.resolve(__dirname, '../lab', key));
    const png = PNG.sync.read(bytes);
    assert.deepEqual([png.width, png.height], [part.width, part.height]);
    let visible = 0;
    let feathered = 0;
    const extent = [Infinity, Infinity, -Infinity, -Infinity];
    const { x: worldX, y: worldY, w: worldW, h: worldH } = part.bounds;
    assert([worldX, worldY, worldW, worldH].every(Number.isFinite) && worldW > 0 && worldH > 0, `${id} 的世界坐标范围无效`);
    for (let y = 0; y < png.height; y++) {
      for (let x = 0; x < png.width; x++) {
        const alpha = png.data[(y * png.width + x) * 4 + 3];
        if (!alpha) continue;
        visible++;
        if (alpha < 255) feathered++;
        if (alpha > 24) {
          extent[0] = Math.min(extent[0], x);
          extent[1] = Math.min(extent[1], y);
          extent[2] = Math.max(extent[2], x + 1);
          extent[3] = Math.max(extent[3], y + 1);
        }
        const border = Math.min(x, y, png.width - x - 1, png.height - y - 1);
        assert(border >= manifest.padding, `${id} 的透明边在 ${x},${y} 非空`);
      }
    }
    assert(visible > 0 && feathered > 0 && extent.every(Number.isFinite), `${id} 缺少内容或半透明边`);
    const alphaBounds = [worldX + extent[0] * worldW / png.width, worldY + extent[1] * worldH / png.height,
      worldX + extent[2] * worldW / png.width, worldY + extent[3] * worldH / png.height];
    return { id, width: png.width, height: png.height, padding: manifest.padding, visible, feathered, alphaBounds };
  });
}

function pixelStats(left, right) {
  assert.deepEqual([left.width, left.height], [right.width, right.height]);
  let union = 0, intersection = 0, fringe = 0, fringeError = 0, totalError = 0, maxError = 0, leftArea = 0, rightArea = 0;
  for (let i = 0; i < left.data.length; i += 4) {
    const a = left.data[i + 3], b = right.data[i + 3];
    if (a > 24) leftArea++;
    if (b > 24) rightArea++;
    if (a <= 24 && b <= 24) continue;
    union++;
    if (a > 24 && b > 24) intersection++;
    let error = Math.abs(a - b);
    for (let c = 0; c < 3; c++) error = Math.max(error, Math.abs(left.data[i + c] * a - right.data[i + c] * b) / 255);
    totalError += error;
    maxError = Math.max(maxError, error);
    if (Math.min(a, b) < 230) { fringe++; fringeError += error; }
  }
  return { leftArea, rightArea, union, iou: round(union ? intersection / union : 0),
    meanPremultipliedError: round(union ? totalError / union : 0), maxPremultipliedError: round(maxError),
    fringePixels: fringe, fringeMeanError: round(fringe ? fringeError / fringe : 0) };
}

const visuals = {
  static: { static: 1, freeze: 1 },
  'half-pout': { freeze: 1, set: 'expressionPreview:0.5' },
  'closed-eye': { freeze: 1, set: 'expressionPreview:0.5,eyePreview:1' },
  'tail-press': { probe: 'tail', steps: 60, px: 806, py: 523 },
  'tail-only': { static: 1, freeze: 1, only: 'tail' },
  'only-face-pout': { freeze: 1, only: 'face-pout', set: 'expressionPreview:1' },
  'hide-tail': { static: 1, freeze: 1, hide: 'tail' },
};

async function visualCase(context, url, directory, name, params) {
  const images = {};
  const states = {};
  for (const renderer of renderers) {
    states[renderer] = await usingPage(context, url, { ...params, renderer }, async page => {
      const state = await page.evaluate(readGlState);
      verifyBackend(state, renderer);
      await page.evaluate(() => {
        const svg = document.getElementById('stage');
        const canvas = document.getElementById('gpuStage');
        for (const element of document.body.querySelectorAll('*')) {
          const isStage = element === svg || element === canvas || svg.contains(element);
          element.style.setProperty('visibility', isStage ? 'visible' : 'hidden', 'important');
        }
        // Product HUD updates may create new explicitly visible descendants.
        // Hide their fixed containers too, without touching the scene layout.
        for (const id of ['hud', 'panel', 'hint', 'loading']) document.getElementById(id)?.style.setProperty('display', 'none', 'important');
        for (const button of document.querySelectorAll('button')) button.style.setProperty('display', 'none', 'important');
      });
      await page.addStyleTag({ content: 'html,body,.wrap { background: transparent !important; }' });
      const file = path.join(directory, `${name}-${renderer}.png`);
      images[renderer] = PNG.sync.read(await page.screenshot({ path: file, omitBackground: true, timeout: 20000 }));
      for (const [background, color] of (name === 'static' || name === 'tail-only') ? [['white', '#fff'], ['black', '#000']] : []) {
        const style = await page.addStyleTag({ content: `html,body { background: ${color} !important; }` });
        await page.screenshot({ path: path.join(directory, `${name}-${renderer}-${background}.png`), timeout: 20000 });
        await style.evaluate(element => element.remove());
      }
      return { backend: state, scene: await readProbe(page) };
    });
  }
  const metrics = pixelStats(images.gpu, images.svg);
  const result = { metrics, states };
  assert(metrics.leftArea > 1000 && metrics.rightArea > 1000, JSON.stringify(result.metrics));
  // Broad gates catch missing/misplaced layers. The PNGs and metrics carry the
  // finer expression/edge fidelity evidence for design review.
  assert(metrics.iou >= 0.85 && metrics.meanPremultipliedError <= 30, JSON.stringify(metrics));
  return { ...result, images };
}

async function readProbe(page) {
  return page.evaluate(() => {
    const m = window.__mera;
    return { hud: document.getElementById('hudText').textContent, frozen: m.state.frozen, zone: m.pointer.zone,
      mood: Object.fromEntries(['eyes', 'tailAmt', 'pout', 'poutFace', 'poutBlink'].map(key => [key, m.mood[key]])),
      preview: [m.P.expressionPreview, m.P.eyePreview],
      visible: m.scene.items.filter(it => it.visible !== false).map(it => it.id),
      mesh: Object.fromEntries(m.scene.items.filter(it => it.mesh).map(({id, mesh}) => [id, {
        points: mesh.parts.length, max: Math.max(...mesh.parts.map(p => Math.hypot(p.x - p.ox, p.y - p.oy))),
        sumX: mesh.parts.reduce((total, p) => total + p.x, 0),
        sumY: mesh.parts.reduce((total, p) => total + p.y, 0),
      }])),
    };
  });
}

async function qualityCase(page, textures) {
  const quality = page.locator('#quality');
  const values = ['1', '1.8', '0.7', '1'];
  const samples = [];
  for (const [index, value] of values.entries()) {
    if (index) {
      await page.evaluate(() => { window.qaBeforeScene = window.__mera.scene; });
      // Use the same change event as the selector, including when mobile CSS hides the panel.
      await quality.evaluate((select, value) => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
      await page.waitForFunction(() => window.__mera.scene !== window.qaBeforeScene, null, { timeout: 15000 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await waitForGpu(page);
    }
    const state = await page.evaluate(readGlState);
    verifyBackend(state, 'gpu');
    const probe = await readProbe(page);
    samples.push({ value, mesh: probe.mesh, backend: state });
  }
  const body = samples.map(item => item.mesh.body.points);
  assert(body[1] < body[0] && body[2] > body[0] && body[3] === body[0], `精度未重建: ${body}`);
  const mesh = await page.evaluate(() => Object.fromEntries(window.__mera.scene.items.filter(item => item.mesh && item.part.gpu?.bounds).map(({id, mesh, part}) => {
    const bounds = part.gpu.bounds;
    const [x, y, w, h] = Array.isArray(bounds) ? bounds : [bounds.x, bounds.y, bounds.w, bounds.h];
    return [id, { texture: [x, y, w, h], mesh: [mesh.bx, mesh.by, mesh.bx + mesh.bw, mesh.by + mesh.bh] }];
  })));
  const contained = ([l, t, r, b], [left, top, right, bottom]) => l >= left - 1e-4 && t >= top - 1e-4 && r <= right + 1e-4 && b <= bottom + 1e-4;
  const transparentPaddingOutsideMesh = [];
  for (const [id, {texture: [x, y, w, h], mesh: bounds}] of Object.entries(mesh)) {
    if (['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed'].includes(id)) continue; // Atlas uses a shared affine quad, not this mesh.
    const texture = textures.find(entry => entry.id === id);
    assert(texture?.alphaBounds, `缺少 ${id} 的可见像素边界`);
    assert(contained(texture.alphaBounds, bounds), `${id} 的 alpha > 24 像素超出动态网格：${JSON.stringify({ alpha: texture.alphaBounds, bounds })}`);
    if (!contained([x, y, x + w, y + h], bounds)) transparentPaddingOutsideMesh.push(id);
  }
  assert(mesh.tail && mesh.body, '未找到供动态绘制使用的尾巴和身体贴图');
  return { samples, mesh, transparentPaddingOutsideMesh };
}

async function touchCase(page) {
  const session = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    window.qaTouch = [];
    const wrap = document.querySelector('.wrap');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) wrap.addEventListener(type, event => {
      if (event.pointerType !== 'touch') return;
      const { pointer, hitTestAt } = window.__mera;
      window.qaTouch.push({ type, trusted: event.isTrusted, x: pointer.x, y: pointer.y, active: pointer.active,
        captured: wrap.hasPointerCapture(event.pointerId), part: hitTestAt(pointer.x, pointer.y)?.id ?? null });
    });
  });
  async function send(type, point) {
    const coordinates = point && await page.evaluate(worldToScreen, point);
    const touchPoints = coordinates ? [{ x: coordinates[0], y: coordinates[1], id: 1 }] : [];
    await session.send('Input.dispatchTouchEvent', { type, touchPoints });
  }
  try {
    await send('touchStart', [375, 310]);
    await page.waitForFunction(() => window.__mera.pointer.active && window.__mera.pointer.press > 0.3);
    await send('touchMove', [410, 358]);
    await page.waitForFunction(() => window.qaTouch.some(event => event.type === 'pointermove'));
    await send('touchEnd');
    await page.waitForFunction(() => !window.__mera.pointer.active && window.__mera.pointer.press < 0.1);
    await send('touchStart', [806, 523]);
    await page.waitForFunction(() => window.__mera.tailDodge.amount > 0.08);
    await send('touchMove', [746, 568]);
    await page.waitForFunction(() => window.qaTouch.filter(event => event.type === 'pointermove').length === 2);
    await send('touchEnd');
    await page.waitForFunction(() => !window.__mera.pointer.active && window.__mera.tailDodge.amount < 0.04, null, { timeout: 10000 });
    const events = await page.evaluate(() => window.qaTouch);
    assert.deepEqual(events.map(e => e.type), ['pointerdown', 'pointermove', 'pointerup', 'pointerdown', 'pointermove', 'pointerup']);
    assert(events.every(e => e.trusted));
    assert(events[0].part && events[0].captured && events[0].active);
    assert.equal(events[3].part, 'tail');
    assert(events[3].captured && events[3].active);
    assert(events[1].x - events[0].x > 15 && events[4].x - events[3].x < -25);
    const backend = await page.evaluate(readGlState);
    verifyBackend(backend, 'gpu');
    return { events, backend };
  } finally {
    await session.detach();
  }
}

async function contextLoss(page) {
  const before = await page.evaluate(readGlState);
  verifyBackend(before, 'gpu');
  await page.evaluate(() => {
    const canvas = document.getElementById('gpuStage');
    const gl = canvas.getContext('webgl2');
    const ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('缺少 WEBGL_lose_context');
    const events = [];
    window.qaGpuLoss = { canvas, gl, ext, events, scene: window.__mera.scene };
    for (const type of ['webglcontextlost', 'webglcontextrestored']) {
      canvas.addEventListener(type, event => events.push({ type, canceled: event.defaultPrevented, trusted: event.isTrusted }));
    }
    ext.loseContext();
  });
  await page.waitForFunction(() => window.qaGpuLoss.events.some(event => event.type === 'webglcontextlost') &&
    window.__mera.activeRenderer === 'svg', null, { timeout: 12000 });
  const lost = await page.evaluate(readGlState);
  verifyBackend(lost, 'svg');
  assert(lost.events.some(e => e.type === 'webglcontextlost' && e.canceled), '产品应取消默认丢失动作，以允许恢复');
  await page.evaluate(() => window.qaGpuLoss.ext.restoreContext());
  await page.waitForFunction(() => window.qaGpuLoss.events.some(event => event.type === 'webglcontextrestored') &&
    window.__mera.activeRenderer === 'gpu', null, { timeout: 15000 });
  const restored = await page.evaluate(readGlState);
  verifyBackend(restored, 'gpu');
  assert.equal(restored.diagnostics.restoreCount, before.diagnostics.restoreCount + 1);
  assert(await page.evaluate(() => document.getElementById('gpuStage') === window.qaGpuLoss.canvas &&
    window.__mera.scene === window.qaGpuLoss.scene), '恢复时替换了画布或场景');
  return { before, lost, restored };
}

function motionHarness() {
  const file = path.join(__dirname, 'check-motion-speed.cjs');
  let source = readFileSync(file, 'utf8');
  function replace(needle, replacement) {
    const start = source.indexOf(needle);
    assert(start >= 0 && source.indexOf(needle, start + needle.length) < 0, `运动工具入口变化: ${needle.slice(0, 65)}`);
    source = source.slice(0, start) + replacement + source.slice(start + needle.length);
  }
  replace(`  const worldToScreen = point => page.evaluate(([x, y]) => {
    const matrix = document.querySelector('#stage [data-mera-breath]').getScreenCTM();
    const screen = new DOMPoint(x, y).matrixTransform(matrix);
    return [screen.x, screen.y];
  }, point);`, `  const worldToScreen = point => page.evaluate(${worldToScreen.toString()}, point);`);
  replace("    const body = breath.querySelector('[data-part=\"body\"]');", "    const body = breath?.querySelector('[data-part=\"body\"]');");
  replace("pose: [stage.style.transform, breath.getAttribute('transform'), body?.getAttribute('transform')],", `pose: m.activeRenderer === 'gpu'
          ? [m.scene.body.mesh.parts[0]?.x, m.scene.body.mesh.parts[0]?.y, state.t]
          : [stage.style.transform, breath?.getAttribute('transform'), body?.getAttribute('transform')],`);
  replace('        timestamp, t: state.t,', '        backend: m.activeRenderer, timestamp, t: state.t,');
  replace('    result.page = await page.evaluate(() => ({', `    if (address.searchParams.get('renderer') === 'gpu') await (${waitForGpu.toString()})(page);
    result.backend = await page.evaluate(${readGlState.toString()});
    verifyBackend(result.backend, address.searchParams.get('renderer'));
    result.page = await page.evaluate(() => ({`);
  replace("main().catch(error => { console.error(error.stack); process.exitCode = 1; });", 'module.exports = { runCase };');
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.require = createRequire(file);
  loaded._compile('const verifyBackend = ' + verifyBackend.toString() + ';\n' + source, file);
  return loaded.exports.runCase;
}

async function performanceCases(context, url, check) {
  const runCase = motionHarness();
  for (const [index, mode] of modes.entries()) {
    const order = index % 2 === 0 ? renderers : [...renderers].reverse();
    for (const renderer of order) {
      await check(`perf-${mode}-${renderer}`, async () => {
        const sample = await runCase(context, new URL(addressOf(url, { renderer })), mode);
        assert(sample.ok, sample.error || sample.cleanupError);
        assert(sample.data.samples.frames.every(frame => frame.backend === renderer), '采样期间渲染器发生切换');
        return sample;
      });
    }
  }
}

async function main() {
  const [output, selection = 'all'] = process.argv.slice(2);
  if (!output || output === '--help' || output === '-h') {
    console.log('node tools/check-gpu-lab.cjs <输出目录> [all|verify|perf]');
    console.log('MERA_QA_BUNDLE 可指定测试的单文件离线包，默认 dist/mera-lab.html');
    console.log('MERA_QA_CASES 用 JavaScript 正则筛选用例名，例如 ^visual-(static|half-pout)$');
    if (!output) process.exitCode = 1;
    return;
  }
  if (output === '--self-check') {
    assert.equal(typeof motionHarness(), 'function');
    const a = new PNG({ width: 2, height: 1 });
    const b = new PNG({ width: 2, height: 1 });
    a.data.set([255, 255, 255, 255, 0, 0, 0, 0]);
    b.data.set(a.data);
    assert.equal(pixelStats(a, b).iou, 1);
    assert.equal(pixelStats(a, b).meanPremultipliedError, 0);
    b.data.set([0, 0, 0, 0], 0);
    assert.equal(pixelStats(a, b).iou, 0);
    assert.equal(pixelStats(a, b).meanPremultipliedError, 255);
    console.log('PASS motion harness and RGBA fixture');
    return;
  }
  assert(['all', 'verify', 'perf'].includes(selection), `未知测试分组 ${selection}`);
  const directory = path.resolve(output);
  const filename = bundle();
  const bytes = await fs.readFile(filename);
  const url = pathToFileURL(filename).href;
  await fs.mkdir(directory, { recursive: true });
  const caseFilter = process.env.MERA_QA_CASES ? new RegExp(process.env.MERA_QA_CASES) : null;
  const report = { bundle: filename, sha256: sha(bytes), selection, caseFilter: caseFilter?.source ?? null, viewport: viewports.mobile, cases: [] };
  let textures;
  const getTextures = () => textures ??= textureChecks(bytes.toString('utf8'));
  const check = async (name, run) => {
    if (caseFilter && !caseFilter.test(name)) return;
    try {
      const data = await run();
      report.cases.push({ name, ok: true, data });
      console.log('PASS', name, data?.data?.fps === undefined ? '' : `${data.data.fps} rAF/s | P95 ${data.data.p95Ms} ms`);
    } catch (error) {
      report.cases.push({ name, ok: false, error: error.stack });
      console.error('FAIL', name, error.message);
      process.exitCode = 1;
    }
  };
  let browser;
  try {
    if (selection !== 'perf') await check('png-transparent-padding', async () => getTextures());
    browser = await launchChromium();
    report.browser = browser.version();
    report.system = await browserInfo(browser);
    if (selection !== 'perf') {
      const context = await browser.newContext({ ...viewports.mobile, offline: true });
      const pageCase = (name, params, run) => check(name, () => usingPage(context, url, params, run));
      const captured = {};
      // Retain the case name used by existing MERA_QA_CASES filters.
      await pageCase('default-gpu-diagnostics', { renderer: 'gpu' }, async page => {
        const state = await page.evaluate(readGlState);
        verifyBackend(state, 'gpu');
        report.channel = classifyGl(state.contexts, report.system);
        assert(report.channel.actualRenderer, '无法读取真实 GL renderer 名称');
        return state;
      });
      await check('auto-software-svg-no-decode', () => usingPage(context, url, { renderer: 'auto' }, async page => {
        await page.waitForFunction(() => window.__mera.activeRenderer === 'svg' &&
          document.getElementById('rendererStatus')?.textContent.includes('检测到软件图形通道，自动使用 SVG。'),
        null, { timeout: 15000 });
        // Sample after the policy decision and allow scheduled rendering work to run.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const state = await page.evaluate(readGlState);
        verifyBackend(state, 'svg');
        const gl = state.contexts.find(entry => !entry.lost);
        assert(gl && state.diagnostics?.softwareHint, 'auto 未取得软件 GL 通道证据');
        assert.equal(state.diagnostics.unmaskedRenderer, gl.unmaskedRenderer);
        assert.equal(state.diagnostics.ready, false, 'auto 回退时不应准备 GPU 资源');
        assert.equal(state.diagnostics.error, null, 'auto 软件回退不应当作 GL 错误');
        const activity = await page.evaluate(() => ({
          pngDecodes: window.qaPngDecodes,
          attachedGpuTextures: window.__mera.scene.items.filter(item => item.part.gpu?.image).map(item => item.id),
          status: document.getElementById('rendererStatus')?.textContent,
        }));
        assert.equal(activity.pngDecodes, 0, 'auto 软件回退仍触发了内联 PNG 解码');
        assert.deepEqual(activity.attachedGpuTextures, [], 'auto 软件回退仍加载了 GPU 贴图');
        return { ...state, ...activity };
      }, { initScript: countPngDecodes }));
      for (const [name, params] of Object.entries(visuals)) {
        await check(`visual-${name}`, async () => {
          const { images, ...data } = await visualCase(context, url, directory, name, params);
          captured[name] = images;
          return data;
        });
      }
      await check('layer-only-hide', async () => {
        const stats = {};
        for (const renderer of renderers) {
          assert(captured.static && captured['tail-only'] && captured['hide-tail'], '缺少层序视觉样本');
          const only = pixelStats(captured.static[renderer], captured['tail-only'][renderer]);
          const hidden = pixelStats(captured.static[renderer], captured['hide-tail'][renderer]);
          assert(only.rightArea < only.leftArea * 0.7, 'only=tail 仍绘制其他部件');
          assert(hidden.rightArea < hidden.leftArea && hidden.iou < 0.98, 'hide=tail 未移除尾部');
          stats[renderer] = { only, hidden };
        }
        return stats;
      });
      await pageCase('gpu-quality-rebuild', { renderer: 'gpu' }, page => qualityCase(page, getTextures()));
      await pageCase('gpu-context-loss-restoration', { renderer: 'gpu' }, contextLoss);
      await pageCase('gpu-touch-head-and-tail', { renderer: 'gpu' }, touchCase);
      await pageCase('explicit-svg-fallback', { renderer: 'svg' }, async page => {
        const state = await page.evaluate(readGlState);
        verifyBackend(state, 'svg');
        assert.equal(state.diagnostics, null, '显式 SVG 初始化了 GPU 渲染器');
        return state;
      });
      for (const [probe, steps] of [['verify', 90], ['tail', 60], ['rub', 90], ['fast', 90], ['dragdown', 120], ['bench', 1]]) {
        await check(`probe-${probe}`, async () => {
          const results = {};
          for (const renderer of renderers) results[renderer] = await usingPage(context, url, { renderer, probe, steps }, async page => {
            verifyBackend(await page.evaluate(readGlState), renderer);
            return readProbe(page);
          });
          for (const v of Object.values(results)) assert(v.frozen, 'probe 未冻结');
          assert.deepEqual(results.gpu.mesh, results.svg.mesh, 'GPU 与 SVG 的 probe 网格不同');
          assert.deepEqual(results.gpu.mood, results.svg.mood);
          const value = results.gpu;
          if (probe === 'verify') assert.match(value.hud, /VERIFY.*残余\s+0\.0\d/);
          if (probe === 'tail') assert(value.mood.tailAmt > 0.1 && value.mood.pout < 0.1);
          if (probe === 'rub') assert(value.mood.pout > 0.5);
          if (probe === 'fast') assert(value.mood.eyes > 0.8);
          if (probe === 'dragdown') assert(value.mesh.body.max > 2);
          if (probe === 'bench') assert.match(value.hud, /BENCH/);
          return results;
        });
      }
      await context.close();
      const blocked = await browser.newContext({ ...viewports.mobile, offline: true });
      await blocked.addInitScript(blockWebGL);
      await check('unavailable-webgl-fallback', () => usingPage(blocked, url, {}, async page => {
        const state = await page.evaluate(readGlState);
        verifyBackend(state, 'svg');
        assert(state.requests.length > 0 && state.requests.every(request => !request.available));
        assert(await page.locator('#stage [data-part]').count() >= 15, 'SVG 回退未挂载场景');
        return state;
      }, { expectGpu: false }));
      await blocked.close();
    }
    if (selection !== 'verify') {
      const context = await browser.newContext({ ...viewports.mobile, offline: true });
      await performanceCases(context, url, check);
      await context.close();
      const first = report.cases.find(c => c.name.endsWith('-gpu') && c.name.startsWith('perf-') && c.ok);
      if (!report.channel && first) report.channel = classifyGl(first.data.backend.contexts, report.system);
      report.compare = modes.map(mode => ({ mode, ...Object.fromEntries(renderers.map(renderer => {
        const sample = report.cases.find(c => c.name === `perf-${mode}-${renderer}`)?.data?.data;
        return [renderer, sample ? { fps: sample.fps, p95Ms: sample.p95Ms, slowFrames: sample.slowFrames } : null];
      })) }));
      console.table(report.compare.map(({ mode, gpu, svg }) => ({ mode, gpu: gpu?.fps, svg: svg?.fps,
        gpuP95: gpu?.p95Ms, svgP95: svg?.p95Ms })));
    }
    assert.equal(sha(await fs.readFile(filename)), report.sha256, '测试期间离线包变更');
  } finally {
    try { if (browser) await browser.close(); }
    finally {
      const file = path.join(directory, 'report.json');
      await json(file, report);
      console.log(file);
    }
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
