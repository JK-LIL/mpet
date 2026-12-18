#!/usr/bin/env node
// Mera 手机嵌入页独立回归。在 mpet 根目录运行：
//   node tools/check-pet-embed.cjs /tmp/mera-pet-embed [all|css|gpu|theme|fallback|avatar]
//   MERA_QA_BUNDLE=/tmp/mera-71345c3.html node tools/check-pet-embed.cjs /tmp/mera-old-css css
//   MERA_QA_BUNDLE=/tmp/mera-006f543.html node tools/check-pet-embed.cjs /tmp/mera-good-css css
// MERA_QA_GPU_TIMEOUT_MS 覆盖 GPU 切换等待上限（默认 180 s，含 SwiftShader 生成时间）。
// MERA_QA_THEME_RENDERER=svg|gpu 覆盖深色主题用例的渲染器（默认 gpu，对应 Android 宿主 URL）。
//
// 目标是真实交互，而不是 ?probe 的定格结果：
// - CDP 触摸事件（isTrusted pointerdown/move/up）从当前画面动态找头/爪落点，不依赖固定像素；
// - 头部拖动时观察顶层部件是否真的获得整体形变，并捕获被浏览器静默拒绝的 CSS matrix 写入；
// - 强制 WebGL2 页面验证 canvas 可见、WebGL2 上下文、真实 drawElements 调用与纹理/图集；
// - 首帧以 html.dataset.meraReady === 'true' 且收到 mera-ready 为准，按 Android 10 s 预算记录；
// - 深/浅主题透明底、实际交互和同页主题切换的字符像素一致性；
// - WebGL2 启动不可用、运行时纹理生成失败、上下文丢失后的 SVG 回退与恢复；
// - 头像保持 renderer=svg，不进入宠物 GPU/主题路径。
//
// 本脚本只写输出目录，不改应用源码，不操作手机。无头 Chromium 使用 SwiftShader；
// 首帧/GPU 时间与设备 rAF 只能作为本机与相对回归参考，不是 Adreno WebView 实测。
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { launchChromium } = require('./check-headless-gl.cjs');

// 复用 check-headless-gl 已加载的 Playwright，不写死本机路径。
// 可用 MERA_QA_PNG_MODULE 显式覆盖 PNG 解码模块。
function loadPngCodec() {
  if (process.env.MERA_QA_PNG_MODULE) return require(process.env.MERA_QA_PNG_MODULE);
  const cache = Object.keys(require.cache);
  const bundle = cache.find(file => /node_modules[\\/]playwright-core[\\/]lib[\\/]utilsBundle\.js$/.test(file));
  if (bundle) return require(bundle);
  const core = cache.find(file => /node_modules[\\/]playwright-core[\\/]index\.js$/.test(file));
  if (core) {
    const candidate = path.join(path.dirname(core), 'lib/utilsBundle.js');
    try { return require(candidate); } catch {}
  }
  try { return require('playwright-core/lib/utilsBundle.js'); } catch {}
  throw new Error('找不到 Playwright PNG 解码器；请设置 MERA_QA_PNG_MODULE 指向 playwright-core/lib/utilsBundle.js');
}
const { PNG } = loadPngCodec();

const ROOT = path.resolve(__dirname, '..');
const VIEWPORT = { width: 384, height: 639 };
const DPR = 2.8125;
const READY_LIMIT_MS = 10_000;
const READY_WAIT_MS = 20_000;
const GPU_WAIT_MS = Number(process.env.MERA_QA_GPU_TIMEOUT_MS || 180_000);
const CASES = ['css', 'gpu', 'theme', 'fallback', 'avatar'];
// 与 Android MeraPetScreen.kt 的宿主渐变一致，仅用于人工看透明边/对比度，不参与通过判定。
const HOST_BASE = {
  light: [[251, 247, 254], [231, 221, 246]],
  dark: [[36, 28, 49], [17, 14, 23]],
};

const round = value => Number(value.toFixed(2));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// ---------------------------------------------------------------------------
// 页面启动前注入的只读观测与故障注入。不得访问外部变量。
// ---------------------------------------------------------------------------
function installHooks(options) {
  const round = value => Number(value.toFixed(2));
  const qa = window.__qa = {
    readyEvents: [], rendererEvents: [], transitions: [],
    paint: {}, longTasks: {count: 0, totalMs: 0, maxMs: 0},
    gl: {contexts: 0, blocked: 0, drawArrays: 0, drawElements: 0, texImage2D: 0, texSubImage2D: 0},
    pointerEvents: [],
    faults: {blobDecodeAttempts: 0, blobDecodes: 0, blobDecodeFailures: 0, prebuiltImageDecodes: 0},
    unhandled: [],
  };

  function surface(element) {
    if (!element) return null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      hidden: element.hasAttribute('hidden'),
      display: style.display, visibility: style.visibility, opacity: style.opacity,
      width: round(rect.width), height: round(rect.height),
    };
  }

  function snapshot() {
    const html = document.documentElement;
    return {
      at: round(performance.now()),
      ready: html?.dataset.meraReady ?? null,
      renderer: html?.dataset.meraRenderer ?? null,
      theme: html?.dataset.theme ?? null,
      isReady: html?.classList.contains('is-ready') ?? false,
      stage: surface(document.getElementById('stage')),
      canvas: surface(document.getElementById('gpuStage')),
    };
  }

  let previous = null;
  function transition(kind) {
    const current = snapshot();
    const key = JSON.stringify([current.ready, current.renderer, current.theme, current.isReady, current.stage, current.canvas]);
    if (key === previous) return;
    previous = key;
    if (qa.transitions.length < 400) qa.transitions.push({kind, ...current});
  }
  transition('initial');
  new MutationObserver(() => transition('mutation')).observe(document, {
    subtree: true, attributes: true,
    attributeFilter: ['class', 'hidden', 'data-mera-ready', 'data-mera-renderer', 'data-theme'],
  });
  document.addEventListener('DOMContentLoaded', () => transition('DOMContentLoaded'));

  window.addEventListener('mera-ready', event => {
    qa.readyEvents.push({...snapshot(), type: event.type, synthetic: !event.isTrusted});
  });
  window.addEventListener('mera-renderer', event => {
    qa.rendererEvents.push({...snapshot(), type: event.type, synthetic: !event.isTrusted});
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason?.message ?? event.reason;
    if (qa.unhandled.length < 20) qa.unhandled.push(String(reason).slice(0, 500));
  });

  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-paint' || entry.name === 'first-contentful-paint') qa.paint[entry.name] = round(entry.startTime);
      }
    }).observe({type: 'paint', buffered: true});
  } catch {}
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.entryType !== 'longtask') continue;
        qa.longTasks.count++;
        qa.longTasks.totalMs += entry.duration;
        qa.longTasks.maxMs = Math.max(qa.longTasks.maxMs, entry.duration);
      }
    }).observe({entryTypes: ['longtask']});
  } catch {}

  for (const [name, key] of [['drawArrays', 'drawArrays'], ['drawElements', 'drawElements'],
    ['texImage2D', 'texImage2D'], ['texSubImage2D', 'texSubImage2D']]) {
    const proto = window.WebGL2RenderingContext?.prototype;
    if (!proto || typeof proto[name] !== 'function') continue;
    const original = proto[name];
    proto[name] = function (...args) {
      qa.gl[key]++;
      return Reflect.apply(original, this, args);
    };
  }
  for (const Ctor of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    if (!Ctor?.prototype?.getContext) continue;
    const original = Ctor.prototype.getContext;
    Ctor.prototype.getContext = function (type, ...args) {
      if (String(type).toLowerCase() === 'webgl2' && options?.blockWebGL2) {
        qa.gl.blocked++;
        return null;
      }
      const context = Reflect.apply(original, this, [type, ...args]);
      if (context && String(type).toLowerCase() === 'webgl2') qa.gl.contexts++;
      return context;
    };
  }
  if (window.HTMLImageElement?.prototype?.decode) {
    const original = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function (...args) {
      const source = this.currentSrc || this.src || '';
      if (/^data:image\/webp[;,]/i.test(source)) qa.faults.prebuiltImageDecodes++;
      if (/^blob:/i.test(source)) {
        qa.faults.blobDecodeAttempts++;
        if (options?.failBlobDecode) {
          qa.faults.blobDecodeFailures++;
          return Promise.reject(new Error('QA 注入：纹理解码失败'));
        }
        qa.faults.blobDecodes++;
      }
      return Reflect.apply(original, this, args);
    };
  }

  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    window.addEventListener(type, event => {
      if (event.pointerType !== 'touch') return;
      if (qa.pointerEvents.length >= 3000) return;
      qa.pointerEvents.push({
        type, trusted: event.isTrusted,
        x: round(event.clientX), y: round(event.clientY),
      });
    }, true);
  }
}

// ---------------------------------------------------------------------------
// 页面内探测工具：动态目标、DOM/网格姿态、真实手势期间的样式写入观测。
// 仅通过 ?debug=1 暴露的 window.__mera 观测，不修改产品渲染路径。
// ---------------------------------------------------------------------------
function installProbeToolsInPage() {
  const m = window.__mera;
  const q = window.__qa;
  if (!m || !q) throw new Error('缺少 ?debug=1 的 window.__mera 或观测对象');
  if (window.__qaTools) return;

  const SOFT_PARTS = Object.freeze(['tail', 'haunches', 'ears', 'body', 'chest-ruff', 'limbs', 'ahoge', 'hair-wings', 'hair-locks']);
  const HEAD_PARTS = new Set(['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed', 'ahoge', 'hair-wings', 'hair-locks']);
  const spied = new WeakSet();
  const topParts = () => [...document.querySelectorAll('#stage [data-mera-breath] > [data-part]')];
  const idOf = element => element.getAttribute('data-part');
  const qaRound = value => Number(value.toFixed(2));
  const wrapRect = () => document.querySelector('.wrap').getBoundingClientRect();
  const cssSpy = q.cssSpy = q.cssSpy || {invalid: 0, valid: 0, writes: 0, firstInvalid: []};

  function armStyleSpies() {
    for (const element of topParts()) {
      if (spied.has(element.style)) continue;
      const desc = Object.getOwnPropertyDescriptor(element.style, 'transform');
      if (!desc || !desc.configurable) continue;
      Object.defineProperty(element.style, 'transform', {
        configurable: true, enumerable: true,
        get() { return this.getPropertyValue('transform'); },
        set(value) {
          const text = String(value ?? '');
          cssSpy.writes++;
          if (text && !CSS.supports('transform', text)) {
            cssSpy.invalid++;
            if (cssSpy.firstInvalid.length < 6) cssSpy.firstInvalid.push(text);
          } else {
            cssSpy.valid++;
          }
          this.setProperty('transform', text);
        },
      });
      spied.add(element.style);
    }
  }
  armStyleSpies();

  function clientFor(wx, wy) {
    const rect = wrapRect();
    const b = m.scene.body.part.bounds;
    const pivotX = b.x + b.w * 0.5;
    const pivotY = b.y + b.h * 0.62;
    const breath = 1 + Math.sin(m.state.t * Math.PI * 2 * m.P.breathSpeed) * m.P.breathAmp;
    const px = m.cam.tx + (pivotX + (wx - pivotX) * breath) * m.cam.s;
    const py = m.cam.ty + (pivotY + (wy - pivotY) * breath) * m.cam.s;
    return {
      x: rect.left + px * rect.width / m.cam.cw,
      y: rect.top + py * rect.height / m.cam.ch,
    };
  }

  // 按当前可见像素找目标，不读取旧姿态的固定屏幕坐标。
  function findTarget(kind, nominal) {
    const paw = kind === 'paw-left' || kind === 'paw-right';
    const side = kind === 'paw-left' ? 'left' : 'right';
    const nom = nominal || (paw ? (side === 'left' ? [269, 750] : [457, 768]) : [380, 300]);
    const boxes = paw
      ? [{x: nom[0] - 90, x1: nom[0] + 90, y: nom[1] - 90, y1: nom[1] + 90, step: 8},
        {x: 40, x1: 660, y: 630, y1: 890, step: 12}]
      : [{x: nom[0] - 100, x1: nom[0] + 100, y: nom[1] - 100, y1: nom[1] + 100, step: 10},
        {x: 60, x1: 720, y: 60, y1: 600, step: 14}];
    let best = null;
    let bestDistance = Infinity;
    let candidates = 0;
    for (const box of boxes) {
      for (let y = Math.max(0, box.y); y <= box.y1; y += box.step) {
        for (let x = Math.max(0, box.x); x <= box.x1; x += box.step) {
          let part;
          let zone;
          let hitSide;
          if (paw) {
            if (m.pawSideAt(x, y) !== side) continue;
            part = 'limbs';
            zone = 'paw';
            hitSide = side;
          } else {
            const hit = m.hitTestAt(x, y);
            if (!hit || !HEAD_PARTS.has(hit.id)) continue;
            part = hit.id;
            zone = 'head';
          }
          candidates++;
          const distance = Math.hypot(x - nom[0], y - nom[1]);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = {world: [x, y], part, zone, side: hitSide};
          }
        }
      }
      if (best) break;
    }
    if (!best) return null;
    return {...best, client: clientFor(best.world[0], best.world[1]), nominal: nom, candidates, distance: qaRound(bestDistance)};
  }

  function readDom() {
    const result = {};
    for (const element of topParts()) {
      result[idOf(element)] = {css: element.style.transform, attr: element.getAttribute('transform')};
    }
    return result;
  }
  function readMesh() {
    const result = {};
    for (const item of m.scene.items) {
      if (!item.mesh) continue;
      let peak = 0;
      for (const point of item.mesh.parts) {
        const distance = Math.hypot(point.x - point.ox, point.y - point.oy);
        if (distance > peak) peak = distance;
      }
      result[item.id] = peak;
    }
    return result;
  }
  function readComputed() {
    return Object.fromEntries(topParts().map(element => [idOf(element), getComputedStyle(element).transform]));
  }

  function startWatch() {
    armStyleSpies();
    cssSpy.invalid = 0;
    cssSpy.valid = 0;
    cssSpy.writes = 0;
    cssSpy.firstInvalid = [];
    q.pointerEvents = [];
    const baseline = {
      dom: readDom(), computed: readComputed(), mesh: readMesh(),
      pointer: {active: m.pointer.active, zone: m.pointer.zone},
      renderer: m.activeRenderer,
    };
    const watch = {startAt: performance.now(), baseline, samples: [], stop: false, raf: 0};
    const tick = () => {
      if (watch.stop) return;
      const sample = {at: performance.now(), dom: readDom(), mesh: readMesh()};
      if (watch.samples.length < 1500) watch.samples.push(sample);
      watch.raf = requestAnimationFrame(tick);
    };
    watch.raf = requestAnimationFrame(tick);
    q.watch = watch;
    return {startAt: watch.startAt, baseline};
  }

  function endWatch() {
    const watch = q.watch;
    if (!watch) throw new Error('姿态 watch 尚未启动');
    watch.stop = true;
    cancelAnimationFrame(watch.raf);
    const ids = Object.keys(watch.baseline.dom);
    const computedNow = readComputed();
    const cssChanged = [];
    const attrChanged = [];
    const computedChanged = [];
    for (const id of ids) {
      if (watch.samples.some(sample => sample.dom[id]?.css !== watch.baseline.dom[id].css)) cssChanged.push(id);
      if (watch.samples.some(sample => sample.dom[id]?.attr !== watch.baseline.dom[id].attr)) attrChanged.push(id);
      if (computedNow[id] !== watch.baseline.computed[id]) computedChanged.push(id);
    }
    const finalMesh = readMesh();
    const mesh = {};
    for (const [id, base] of Object.entries(watch.baseline.mesh)) {
      let peak = base;
      for (const sample of watch.samples) {
        const value = sample.mesh[id] ?? 0;
        if (value > peak) peak = value;
      }
      mesh[id] = {baseline: qaRound(base), peak: qaRound(peak), final: qaRound(finalMesh[id] ?? 0), delta: qaRound(peak - base)};
    }
    const changed = [...new Set([...cssChanged, ...attrChanged])];
    const result = {
      startedAt: qaRound(watch.startAt),
      durationMs: qaRound(performance.now() - watch.startAt),
      samples: watch.samples.length,
      ids,
      baselineRenderer: watch.baseline.renderer,
      renderer: m.activeRenderer,
      cssChanged, attrChanged, changed, computedChanged,
      softChanged: changed.filter(id => SOFT_PARTS.includes(id)),
      computedSoftChanged: computedChanged.filter(id => SOFT_PARTS.includes(id)),
      css: {invalid: cssSpy.invalid, valid: cssSpy.valid, writes: cssSpy.writes, firstInvalid: [...cssSpy.firstInvalid]},
      mesh,
      pointerEvents: q.pointerEvents.slice(),
      baselinePointer: watch.baseline.pointer,
    };
    q.watch = null;
    return result;
  }

  window.__qaTools = {clientFor, findTarget, startWatch, endWatch};
}

async function openPage(browser, {
  bundle, params = {}, viewport = VIEWPORT, dpr = DPR, blockWebGL2 = false, failBlobDecode = false,
}) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: dpr, isMobile: true, hasTouch: true, locale: 'zh-CN',
  });
  const page = await context.newPage();
  const requests = [];
  const allRequests = [];
  const errors = [];
  const warnings = [];
  page.on('request', request => {
    allRequests.push(request.url());
    if (/^https?:/i.test(request.url())) requests.push(request.url());
  });
  page.on('requestfailed', request => {
    errors.push(`requestfailed ${request.failure()?.errorText}: ${request.url()}`);
  });
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    const type = message.type();
    if (type === 'error') errors.push(`console: ${message.text()}`);
    else if (type === 'warning') warnings.push(message.text());
  });
  await page.addInitScript(installHooks, {blockWebGL2, failBlobDecode});
  const url = new URL(pathToFileURL(bundle).href);
  for (const [key, value] of Object.entries({debug: 1, ...params})) url.searchParams.set(key, String(value));
  await page.goto(url.href, {waitUntil: 'load', timeout: 45_000});
  return {context, page, requests, allRequests, errors, warnings, url};
}

function openPetPage(browser, bundle, {theme = 'light', renderer = 'gpu', gpuAtlas = null,
  blockWebGL2 = false, failBlobDecode = false} = {}) {
  const params = {embed: 'pet', theme, renderer};
  if (gpuAtlas) params.gpuAtlas = gpuAtlas;
  return openPage(browser, {bundle, params, blockWebGL2, failBlobDecode});
}

async function pageDigest(page) {
  return page.evaluate(() => {
    const q = window.__qa || {};
    const m = window.__mera;
    const html = document.documentElement;
    const surface = element => {
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {hidden: element.hasAttribute('hidden'), display: style.display, visibility: style.visibility,
        width: Number(rect.width.toFixed(2)), height: Number(rect.height.toFixed(2))};
    };
    return {
      href: location.href,
      viewport: {width: innerWidth, height: innerHeight, dpr: devicePixelRatio},
      html: {ready: html?.dataset.meraReady, renderer: html?.dataset.meraRenderer, theme: html?.dataset.theme,
        isReady: html?.classList.contains('is-ready')},
      stage: surface(document.getElementById('stage')),
      canvas: surface(document.getElementById('gpuStage')),
      loadingVisible: document.getElementById('assetLoading') ? !document.getElementById('assetLoading').hidden : null,
      renderer: m?.activeRenderer ?? null,
      diagnostics: m?.gpuRenderer?.diagnostics ? {...m.gpuRenderer.diagnostics} : null,
      assetLoad: m?.assetLoadState ?? null,
      pointer: m ? {active: m.pointer.active, zone: m.pointer.zone, press: m.pointer.press} : null,
      readyEvents: q.readyEvents ?? [],
      rendererEvents: q.rendererEvents ?? [],
      transitions: (q.transitions ?? []).slice(-12),
      faults: q.faults,
      gl: q.gl,
      unhandled: q.unhandled,
    };
  }).catch(error => ({digestError: error.message}));
}

async function waitReady(page) {
  let timedOut = false;
  try {
    await page.waitForFunction(() => window.__qa && document.documentElement.dataset.meraReady === 'true',
      null, {timeout: READY_WAIT_MS, polling: 100});
  } catch {
    timedOut = true;
  }
  const state = await pageDigest(page);
  if (timedOut) throw new Error(`等待首帧 ready 超过 ${READY_WAIT_MS} ms: ${JSON.stringify(state).slice(0, 1400)}`);
  assert(state.readyEvents.length >= 1, `dataset.meraReady=true 但未收到 mera-ready: ${JSON.stringify(state).slice(0, 1000)}`);
  const first = state.readyEvents[0];
  assert.equal(first.ready, 'true', 'ready 事件时 dataset.meraReady 不是 true');
  assert.equal(first.isReady, true, 'ready 事件时没有 is-ready 类');
  assert(state.readyEvents.every(event => event.synthetic === false || event.synthetic === true), 'bad ready event');
  return {at: first.at, first, all: state.readyEvents};
}

async function waitForGpu(page) {
  try {
    await page.waitForFunction(() => {
      const m = window.__mera;
      const diagnostics = m?.gpuRenderer?.diagnostics;
      return m?.activeRenderer === 'gpu' &&
        document.documentElement.dataset.meraRenderer === 'gpu' &&
        Boolean(diagnostics?.ready) && !diagnostics?.contextLost;
    }, null, {timeout: GPU_WAIT_MS, polling: 200});
  } catch (error) {
    const digest = await pageDigest(page);
    throw new Error(`等待 WebGL2 激活超时（${GPU_WAIT_MS} ms）: ${JSON.stringify(digest).slice(0, 1600)}`);
  }
  await raf(page, 3);
}

async function waitForSvg(page) {
  try {
    await page.waitForFunction(() => {
      const m = window.__mera;
      return m?.activeRenderer === 'svg' && document.documentElement.dataset.meraRenderer === 'svg';
    }, null, {timeout: 20_000, polling: 100});
  } catch (error) {
    throw new Error(`等待 SVG 回退超时: ${JSON.stringify(await pageDigest(page)).slice(0, 1400)}`);
  }
  await raf(page, 2);
}

async function raf(page, count = 1) {
  await page.evaluate(count => new Promise(resolve => {
    let remaining = count;
    const tick = () => {
      remaining--;
      if (remaining <= 0) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), count);
}

async function screenshot(page, directory, name) {
  const file = path.join(directory, name);
  await page.screenshot({path: file, omitBackground: true, timeout: 30_000});
  return {file, name, png: PNG.sync.read(await fs.readFile(file))};
}

function pixelStats(png) {
  const {width, height, data} = png;
  let area = 0;
  let opaque = 0;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 16) {
        area++;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
      if (alpha > 220) opaque++;
    }
  }
  const alphaAt = (x, y) => data[(y * width + x) * 4 + 3];
  return {
    width, height, area, opaque,
    coverage: round(area / (width * height)),
    bbox: area ? [x0, y0, x1 + 1, y1 + 1] : null,
    corners: [alphaAt(0, 0), alphaAt(width - 1, 0), alphaAt(0, height - 1), alphaAt(width - 1, height - 1)],
  };
}

function alphaCompare(left, right) {
  assert.equal(left.width, right.width, 'alphaCompare 宽度不一致');
  assert.equal(left.height, right.height, 'alphaCompare 高度不一致');
  let leftArea = 0, rightArea = 0, intersection = 0, union = 0, fxOnly = 0, diff = 0;
  for (let i = 0; i < left.data.length; i += 4) {
    const a = left.data[i + 3] > 16;
    const b = right.data[i + 3] > 16;
    if (a) leftArea++;
    if (b) rightArea++;
    if (a && b) intersection++;
    if (a || b) union++;
    if (a && !b) fxOnly++;
    if (a !== b) diff++;
  }
  const imageDiff = (() => {
    let changed = 0, total = 0;
    for (let i = 0; i < left.data.length; i += 4) {
      const a = left.data[i + 3], b = right.data[i + 3];
      if (a > 16 || b > 16) {
        total++;
        if (Math.abs(left.data[i] - right.data[i]) > 2 || Math.abs(left.data[i + 1] - right.data[i + 1]) > 2 ||
            Math.abs(left.data[i + 2] - right.data[i + 2]) > 2 || Math.abs(a - b) > 2) changed++;
      }
    }
    return {changed, total, ratio: total ? round(changed / total) : 0};
  })();
  return {leftArea, rightArea, intersection, union, iou: round(union ? intersection / union : 0),
    areaRatio: round(leftArea ? rightArea / leftArea : 0), framesOnlyLeft: fxOnly, maskDiff: diff,
    imageDiff};
}

function compositeHost(png, [top, bottom]) {
  const {width, height, data} = png;
  const out = new PNG({width, height});
  for (let y = 0; y < height; y++) {
    const t = (height - 1) ? y / (height - 1) : 0;
    const bg = [0, 1, 2].map(index => Math.round(top[index] + (bottom[index] - top[index]) * t));
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3] / 255;
      for (let channel = 0; channel < 3; channel++) {
        out.data[offset + channel] = Math.round(data[offset + channel] * alpha + bg[channel] * (1 - alpha));
      }
      out.data[offset + 3] = 255;
    }
  }
  return out;
}

async function writeComposites(png, directory, baseName) {
  const files = [];
  for (const theme of ['light', 'dark']) {
    const composed = compositeHost(png, HOST_BASE[theme]);
    const file = path.join(directory, `${baseName}-over-host-${theme}.png`);
    await fs.writeFile(file, PNG.sync.write(composed));
    files.push(file);
  }
  return files;
}

async function assertTransparentBackground(page, png, {minArea = 40_000, label = 'embed-pet'} = {}) {
  const colors = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).backgroundColor,
    body: getComputedStyle(document.body).backgroundColor,
    wrap: getComputedStyle(document.querySelector('.wrap')).backgroundColor,
  }));
  const transparent = color => /^rgba\(0, 0, 0, 0\)$|^transparent$/.test(color);
  assert(transparent(colors.html) && transparent(colors.body), `${label} 背景不透明: ${JSON.stringify(colors)}`);
  const stats = pixelStats(png);
  assert(stats.corners.every(alpha => alpha === 0), `${label} 截图四角非透明: ${JSON.stringify(stats.corners)}`);
  assert(stats.area >= minArea, `${label} 截图角色面积过小（${stats.area} < ${minArea}），疑似空白/丢部件`);
  assert(stats.coverage < 0.85, `${label} 角色几乎铺满整屏，可能背景不透明: coverage=${stats.coverage}`);
  return {colors, stats};
}

async function assertNoPageIssues(opened, label) {
  assert.deepEqual(opened.errors, [], `${label} 页面错误: ${opened.errors.join(' | ')}`);
  assert.deepEqual(opened.requests, [], `${label} 出现网络请求: ${opened.requests.join(', ')}`);
}

async function assertSurface(page, expected) {
  const state = await page.evaluate(() => {
    const surface = element => {
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {hidden: element.hasAttribute('hidden'), display: style.display, visibility: style.visibility,
        opacity: style.opacity, width: rect.width, height: rect.height};
    };
    return {
      active: window.__mera.activeRenderer,
      dataset: document.documentElement.dataset.meraRenderer ?? null,
      stage: surface(document.getElementById('stage')),
      canvas: surface(document.getElementById('gpuStage')),
    };
  });
  assert.equal(state.active, expected, `活动渲染器不是 ${expected}: ${JSON.stringify(state)}`);
  const visible = element => element && !element.hidden && element.display !== 'none' &&
    element.visibility !== 'hidden' && element.opacity !== '0' && element.width > 0 && element.height > 0;
  if (expected === 'gpu') {
    assert(visible(state.canvas), `GPU canvas 不可见: ${JSON.stringify(state)}`);
    assert(!visible(state.stage), `GPU 模式下 SVG 舞台仍可见: ${JSON.stringify(state)}`);
  } else {
    assert(visible(state.stage), `SVG 舞台不可见: ${JSON.stringify(state)}`);
    assert(!visible(state.canvas), `SVG 模式下 GPU canvas 仍可见: ${JSON.stringify(state)}`);
  }
  return state;
}

async function inspectGpu(page) {
  return page.evaluate(() => {
    const m = window.__mera;
    const canvas = document.getElementById('gpuStage');
    const stage = document.getElementById('stage');
    const rect = canvas.getBoundingClientRect();
    const gl = canvas.getContext('webgl2');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const diagnostics = m.gpuRenderer?.diagnostics;
    const items = m.scene.items.map(item => ({
      id: item.id,
      gpuImage: Boolean(item.part.gpu?.image),
      visible: item.visible !== false,
    }));
    return {
      activeRenderer: m.activeRenderer,
      datasetRenderer: document.documentElement.dataset.meraRenderer,
      datasetGpuAtlas: document.documentElement.dataset.meraGpuAtlas ?? null,
      prebuiltDecodes: window.__qa.faults.prebuiltImageDecodes,
      resources: performance.getEntriesByType('resource').map(entry => entry.name)
        .filter(name => /gpu-atlas-prebuilt\.js(?:\?|$)/.test(name)),
      atlasManifest: (() => {
        try {
          const assets = document.getElementById('mera-assets');
          const map = assets.assetMap ??= JSON.parse(assets.textContent);
          const manifest = JSON.parse(map['assets/expression/atlas.json']);
          return manifest.pages.map(page => ({width: page.width, height: page.height}));
        } catch { return null; }
      })(),
      ready: document.documentElement.dataset.meraReady,
      isReady: document.documentElement.classList.contains('is-ready'),
      canvas: {hidden: canvas.hidden, width: Math.round(rect.width), height: Math.round(rect.height),
        display: getComputedStyle(canvas).display, visibility: getComputedStyle(canvas).visibility},
      stage: {hidden: stage.hasAttribute('hidden'), display: getComputedStyle(stage).display, visibility: getComputedStyle(stage).visibility},
      diagnostics: diagnostics ? {...diagnostics} : null,
      gl: gl ? {
        lost: gl.isContextLost(),
        version: gl.getParameter(gl.VERSION),
        renderer: gl.getParameter(gl.RENDERER),
        vendor: gl.getParameter(gl.VENDOR),
        unmaskedRenderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
        maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
        drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
        error: gl.getError(),
      } : null,
      counters: {...window.__qa.gl},
      atlas: {pages: m.gpuAtlasSizes, count: m.gpuAtlasSizes.length},
      items: {total: items.length, missing: items.filter(item => item.visible && !item.gpuImage).map(item => item.id)},
      assetLoad: m.assetLoadState,
      rendererStatus: document.getElementById('rendererStatus')?.textContent ?? '',
    };
  });
}

async function assertGpuActive(page, {label = 'GPU', requireDraws = true} = {}) {
  const state = await inspectGpu(page);
  assert.equal(state.activeRenderer, 'gpu', `${label}: activeRenderer 不是 gpu: ${JSON.stringify(state)}`);
  assert.equal(state.datasetRenderer, 'gpu', `${label}: dataset.meraRenderer 不是 gpu`);
  assert.equal(state.canvas.hidden, false, `${label}: canvas hidden`);
  assert.equal(state.stage.hidden, true, `${label}: stage 未隐藏`);
  assert(state.canvas.width === VIEWPORT.width && state.canvas.height === VIEWPORT.height,
    `${label}: canvas CSS 尺寸不符 ${state.canvas.width}×${state.canvas.height}`);
  assert(state.gl, `${label}: 没有可用的 WebGL2 上下文`);
  assert.equal(state.gl.lost, false, `${label}: WebGL2 上下文已丢失`);
  assert.match(state.gl.version, /^WebGL 2\.0/i, `${label}: WebGL 版本不是 2.0: ${state.gl.version}`);
  assert.equal(state.gl.error, 0, `${label}: WebGL2 getError()=${state.gl.error}`);
  assert(state.diagnostics?.ready && !state.diagnostics.error && !state.diagnostics.contextLost,
    `${label}: 渲染器诊断未就绪: ${JSON.stringify(state.diagnostics)}`);
  assert.equal(state.diagnostics.mode, 'webgl2');
  assert.deepEqual(state.diagnostics.svgFallbackParts, [], `${label}: 有部件回退为运行时 SVG 纹理`);
  assert(state.atlas.count > 0 && state.atlas.pages.every(page => page.width > 0 && page.height > 0),
    `${label}: 表情图集不可用: ${JSON.stringify(state.atlas)}`);
  if (requireDraws) {
    assert(state.counters.drawElements > 0 || state.counters.drawArrays > 0, `${label}: 没有真实 WebGL draw 调用`);
  }
  return state;
}

async function assertPrebuiltAtlas(page, opened, label = '预烘焙图集') {
  const state = await inspectGpu(page);
  assert.equal(state.datasetGpuAtlas, 'prebuilt', `${label}: dataset.meraGpuAtlas 不是 prebuilt，可能已回退运行时生成`);
  assert.equal(state.assetLoad?.textureSource, 'prebuilt', `${label}: assetLoadState.textureSource 不是 prebuilt`);
  assert.equal(state.prebuiltDecodes, 4, `${label}: 实际解码 WebP 页数不是 4（${state.prebuiltDecodes}）`);
  assert.equal(state.atlas.count, 4, `${label}: GPU 只使用了 ${state.atlas.count} 页，不是 4 页`);
  assert(state.atlasManifest?.length === 4, `${label}: 内联清单不是 4 页: ${JSON.stringify(state.atlasManifest)}`);
  assert.deepEqual(state.atlas.pages.map(page => [page.width, page.height]),
    state.atlasManifest.map(page => [page.width, page.height]), `${label}: GPU 页尺寸与清单不一致`);
  const requested = opened.allRequests.some(url => /gpu-atlas-prebuilt\.js(?:\?|$)/.test(url)) || state.resources.length > 0;
  assert(requested, `${label}: 未观测到 gpu-atlas-prebuilt.js 资源请求/资源计时`);
  return state;
}

async function drawCount(page) {
  return page.evaluate(() => ({drawElements: window.__qa.gl.drawElements, drawArrays: window.__qa.gl.drawArrays,
    texImage2D: window.__qa.gl.texImage2D}));
}

// ---------------------------------------------------------------------------
// 真实触摸拖动
// ---------------------------------------------------------------------------
async function touch(session, type, point) {
  await session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: point ? [{x: point.x, y: point.y, id: 1, radiusX: 4, radiusY: 4, force: 1}] : [],
  });
}

function makePath(kind, start, seed) {
  const paw = kind.startsWith('paw');
  const side = kind === 'paw-left' ? -1 : 1;
  const moves = paw ? 22 : 26;
  const phase = (seed % 7) * 0.73 + 0.4;
  const points = [];
  for (let index = 1; index <= moves; index++) {
    const t = index / moves;
    let dx, dy;
    if (paw) {
      dx = side * (t * 18 + Math.sin(t * Math.PI * 1.6 + phase) * 3.5);
      dy = t * 28 + Math.sin(t * Math.PI * 2.2 + phase * 0.7) * 2.5;
    } else {
      dx = Math.sin(t * Math.PI * 1.7 + phase) * 15 + (t - 0.5) * 9;
      dy = Math.sin(t * Math.PI * 1.1 + phase * 0.6) * 8 + (t - 0.5) * 12;
    }
    points.push({
      x: round(clamp(start.x + dx, 10, VIEWPORT.width - 10)),
      y: round(clamp(start.y + dy, 10, VIEWPORT.height - 10)),
    });
  }
  return points;
}

function checkPointerBasics(result, kind) {
  const paw = kind === 'paw-left' || kind === 'paw-right';
  const expectedZone = paw ? 'paw' : 'head';
  const expectedSide = kind === 'paw-left' ? 'left' : 'paw-right' ? 'right' : null;
  const events = result.pointerEvents;
  const count = type => events.filter(event => event.type === type).length;
  const down = events.find(event => event.type === 'pointerdown');
  const moved = events.filter(event => event.type === 'pointermove');
  assert(down, `${kind}: 没有收到 pointerdown: ${JSON.stringify(events.slice(0, 5))}`);
  // 无头浏览器在主线程忙时会把连续触摸移动合批成少量 pointermove；用实际位移和物理响应
  // 判断“拖动发生过”，不把浏览器合批当成触摸未响应。
  assert(moved.length >= 1, `${kind}: 没有收到 pointermove`);
  assert(Math.max(...moved.map(event => Math.hypot(event.x - down.x, event.y - down.y))) > 5,
    `${kind}: pointermove 没有产生真实位移 (${JSON.stringify(moved.slice(0, 3))})`);
  assert(count('pointerup') >= 1, `${kind}: 没有收到 pointerup`);
  assert.equal(count('pointercancel'), 0, `${kind}: 出现 pointercancel`);
  assert(events.every(event => event.trusted), `${kind}: 出现非可信 pointer 事件`);
  assert(result.start.active, `${kind}: 按下后 pointer 未激活`);
  assert.equal(result.start.zone, expectedZone, `${kind}: 按下后 zone=${result.start.zone}`);
  if (paw) {
    assert.equal(result.start.side, expectedSide, `${kind}: 捕获侧别=${result.start.side}`);
    assert.equal(result.end.side, expectedSide, `${kind}: 拖动结束捕获侧别=${result.end.side}`);
  }
  assert(result.end.active, `${kind}: 拖动结束前 pointer 已失活`);
}

async function runGesture(page, session, {kind, nominal, label, duringShot, directory, seed = 1}) {
  const paw = kind.startsWith('paw-');
  const side = kind === 'paw-left' ? 'left' : 'right';
  let target = null;
  let client = null;
  let attempt = 0;
  for (; attempt < 3; attempt++) {
    target = await page.evaluate(({kind, nominal}) => window.__qaTools.findTarget(kind, nominal), {kind, nominal});
    if (!target) throw new Error(`${kind}: 当前画面找不到目标（nominal=${JSON.stringify(nominal)}）`);
    client = await page.evaluate(world => window.__qaTools.clientFor(world[0], world[1]), target.world);
    await page.evaluate(() => window.__qaTools.startWatch());
    await touch(session, 'touchStart', client);
    try {
      await page.waitForFunction(({zone, side}) => {
        const m = window.__mera;
        if (!m?.pointer.active) return false;
        if (m.pointer.zone !== zone) return false;
        return side ? m.paw.capturedSide === side : true;
      }, {zone: paw ? 'paw' : 'head', side: paw ? side : null}, {timeout: 2_500, polling: 50});
      break;
    } catch {
      await touch(session, 'touchEnd');
      await page.waitForFunction(() => !window.__mera.pointer.active, null, {timeout: 3_000}).catch(() => {});
      await page.evaluate(() => { window.__qaTools.endWatch(); });
      await delay(120);
    }
  }
  if (attempt >= 3) {
    throw new Error(`${kind}: 3 次动态找点后仍无法建立真实触摸。target=${JSON.stringify(target)}`);
  }
  const startState = await page.evaluate(() => {
    const m = window.__mera;
    return {active: m.pointer.active, zone: m.pointer.zone, side: m.paw.capturedSide,
      renderer: m.activeRenderer, at: performance.now()};
  });
  const path = makePath(kind, client, seed);
  const wallStart = Date.now();
  try {
    // 像真实触摸屏一样按固定节奏排队发送，不等待慢帧逐条回执；浏览器可以合并投递，
    // 但每个事件都会进入应用的 onMove，帧率低时不会把一次 0.6 s 的拖动拖成十几秒。
    const pending = [];
    for (let index = 0; index < path.length; index++) {
      const due = wallStart + (index + 1) * 22;
      const wait = due - Date.now();
      if (wait > 0) await delay(wait);
      pending.push(touch(session, 'touchMove', path[index]));
    }
    await Promise.all(pending);
    await raf(page, 2);
    await delay(50);
    if (duringShot) await screenshot(page, directory, duringShot);
    await delay(40);
    const endState = await page.evaluate(() => {
      const m = window.__mera;
      return {active: m.pointer.active, zone: m.pointer.zone, side: m.paw.capturedSide,
        renderer: m.activeRenderer, at: performance.now()};
    });
    await touch(session, 'touchEnd');
    await page.waitForFunction(() => !window.__mera.pointer.active, null, {timeout: 4_000, polling: 50});
    await delay(100);
    const metrics = await page.evaluate(() => window.__qaTools.endWatch());
    return {
      kind, label, target, attempts: attempt + 1, client, start: startState, end: endState,
      pathPoints: path.length, wallMs: Date.now() - wallStart, metrics,
      pointerEvents: metrics.pointerEvents, startWasActive: startState.active,
    };
  } catch (error) {
    await touch(session, 'touchEnd').catch(() => {});
    try { await page.evaluate(() => window.__qaTools.endWatch()); } catch {}
    throw error;
  }
}

function resultSummary(result) {
  const metrics = result.metrics;
  return {
    kind: result.kind, label: result.label, target: result.target, attempts: result.attempts,
    start: result.start, end: result.end, wallMs: result.wallMs,
    rendererAtStart: metrics.baselineRenderer, rendererAtEnd: metrics.renderer,
    samples: metrics.samples,
    changed: metrics.changed, softChanged: metrics.softChanged, computedSoftChanged: metrics.computedSoftChanged,
    css: metrics.css, mesh: metrics.mesh, pointerEvents: metrics.pointerEvents,
  };
}

function assertSvgPose(result, label) {
  const metrics = result.metrics;
  assert.equal(metrics.css.invalid, 0,
    `${label}: 发现被拒绝的 CSS transform 写入 ${metrics.css.invalid} 次：${JSON.stringify(metrics.css.firstInvalid)}`);
  assert(metrics.softChanged.length >= 6,
    `${label}: 真实拖动后只有 ${metrics.softChanged.length} 个软体部件获得整体形变（需要 ≥6）：` +
    JSON.stringify({softChanged: metrics.softChanged, cssChanged: metrics.cssChanged, attrChanged: metrics.attrChanged,
      computedSoftChanged: metrics.computedSoftChanged, css: metrics.css}));
}

// ---------------------------------------------------------------------------
// 用例：SVG 交互与 CSS 整体变换回归（也可用来跑旧包正/负基准）
// ---------------------------------------------------------------------------
async function runCss({browser, bundle, directory}) {
  const opened = await openPetPage(browser, bundle, {theme: 'light', renderer: 'svg'});
  try {
    const {page} = opened;
    const ready = await waitReady(page);
    assert(ready.at <= READY_LIMIT_MS, `首帧 ready 超过 Android 10 s 预算：${ready.at} ms`);
    await assertSurface(page, 'svg');
    await raf(page, 2);
    await page.evaluate(installProbeToolsInPage);
    const session = await opened.context.newCDPSession(page);
    const shots = {};
    const readyShot = await screenshot(page, directory, 'css-ready.png');
    shots.ready = readyShot.name;
    const readyInfo = await assertTransparentBackground(page, readyShot.png);
    const head = await runGesture(page, session, {
      kind: 'head', nominal: [370, 292], label: 'head', directory, seed: 1, duringShot: 'css-head-active.png',
    });
    checkPointerBasics(head, 'head');
    assertSvgPose(head, 'svg head');
    const paws = [];
    for (const [kind, nominal, seed] of [['paw-left', [269, 750], 2], ['paw-right', [457, 768], 5]]) {
      const result = await runGesture(page, session, {
        kind, nominal, label: kind, directory, seed, duringShot: `css-${kind}-active.png`,
      });
      checkPointerBasics(result, kind);
      assert.equal(result.metrics.css.invalid, 0, `${kind}: CSS transform 被拒绝 ${result.metrics.css.invalid} 次`);
      const limb = result.metrics.mesh.limbs;
      assert(limb && limb.peak >= 6, `${kind}: 爪子没有产生足够形变: ${JSON.stringify(limb)}`);
      paws.push(resultSummary(result));
    }
    await page.evaluate(() => { window.__mera.state.frozen = false; });
    await raf(page, 2);
    const finalShot = await screenshot(page, directory, 'css-final.png');
    shots.final = finalShot.name;
    const finalInfo = await assertTransparentBackground(page, finalShot.png);
    const state = await page.evaluate(() => {
      const m = window.__mera;
      return {activeRenderer: m.activeRenderer, sceneItems: m.scene.items.length,
        topParts: document.querySelectorAll('#stage [data-mera-breath] > [data-part]').length,
        pointer: {active: m.pointer.active, zone: m.pointer.zone},
        assetLoading: !document.getElementById('assetLoading').hidden};
    });
    assert.equal(state.activeRenderer, 'svg');
    assert(state.sceneItems >= 13 && state.topParts >= 13, `部件不完整: ${JSON.stringify(state)}`);
    assert.equal(state.pointer.active, false, '松手后 pointer 仍处于激活状态');
    await assertNoPageIssues(opened, 'css');
    return {
      readyMs: ready.at, readyEvents: ready.all.length, head: resultSummary(head), paws,
      pointerEvents: {head: head.pointerEvents.slice(0, 8)},
      shots, readyPixels: readyInfo.stats, finalPixels: finalInfo?.stats ?? null, state,
      browserAnnotations: opened.warnings,
    };
  } catch (error) {
    error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
    throw error;
  } finally {
    await opened.context.close();
  }
}

// ---------------------------------------------------------------------------
// GPU 用例：SVG 首帧 → 后台生成 → 无缝切换 → GPU 真交互 → 上下文丢失回退/恢复
// ---------------------------------------------------------------------------
async function readRendererEvents(page) {
  return page.evaluate(() => ({ready: window.__qa.readyEvents, renderer: window.__qa.rendererEvents,
    transitions: window.__qa.transitions}));
}

async function setFrozen(page, value) {
  await page.evaluate(value => { window.__mera.state.frozen = value; }, value);
  await raf(page, 3);
}

async function startSwitchWatch(page) {
  await page.evaluate(() => {
    const stage = document.getElementById('stage');
    const canvas = document.getElementById('gpuStage');
    const m = window.__mera;
    const watch = window.__qaSwitchWatch = {frames: [], stop: false};
    const tick = () => {
      if (watch.stop) return;
      if (watch.frames.length < 3000) watch.frames.push({
        at: performance.now(), renderer: m.activeRenderer,
        dataset: document.documentElement.dataset.meraRenderer,
        stageHidden: stage.hasAttribute('hidden'), canvasHidden: canvas.hasAttribute('hidden'),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopSwitchWatch(page) {
  return page.evaluate(() => {
    const watch = window.__qaSwitchWatch;
    watch.stop = true;
    return watch.frames;
  });
}

async function runGpu({browser, bundle, directory}) {
  const opened = await openPetPage(browser, bundle, {theme: 'light', renderer: 'gpu', gpuAtlas: 'prebuilt'});
  try {
    const {page} = opened;
    const ready = await waitReady(page);
    const readyState = await page.evaluate(() => ({
      ready: document.documentElement.dataset.meraReady,
      renderer: document.documentElement.dataset.meraRenderer,
      isReady: document.documentElement.classList.contains('is-ready'),
      theme: document.documentElement.dataset.theme,
      active: window.__mera.activeRenderer,
    }));
    const readyWasGpu = readyState.active === 'gpu';
    assert.equal(readyState.ready, 'true');
    assert(readyState.renderer === 'svg' || readyState.renderer === 'gpu');
    assert(ready.at <= READY_LIMIT_MS, `首帧 ready 超过 Android 10 s 预算：${ready.at} ms`);
    await raf(page, 2);
    const readyShot = await screenshot(page, directory, 'gpu-ready.png');
    const readyPixels = await assertTransparentBackground(page, readyShot.png);
    await page.evaluate(installProbeToolsInPage);
    const session = await opened.context.newCDPSession(page);

    // 首帧就绪即真实可触摸：在首帧/后台生成阶段先做一次短拖动。
    const quick = await runGesture(page, session, {
      kind: 'head', nominal: [350, 286], label: 'head-at-ready', directory, seed: 3,
    });
    checkPointerBasics(quick, 'head');
    assert.equal(quick.metrics.css.invalid, 0, `首帧拖动发现被拒 CSS 写入: ${JSON.stringify(quick.metrics.css)}`);
    assert(quick.metrics.mesh.body && quick.metrics.mesh.body.delta > 1.5,
      `首帧拖动后身体没有形变: ${JSON.stringify(quick.metrics.mesh.body)}`);
    if (quick.metrics.baselineRenderer === 'svg' && quick.metrics.renderer === 'svg') assertSvgPose(quick, '首帧 SVG 拖动');
    const afterReady = await page.evaluate(() => ({active: window.__mera.activeRenderer,
      dataset: document.documentElement.dataset.meraRenderer}));

    // 如果 GPU 尚未切好，冻结同一物理状态，比较切换前后的可见轮廓；随后解除冻结做 GPU 实交互。
    let preGpuShot = null;
    let preGpuFrozen = false;
    let preGpuImage = null;
    if (afterReady.active === 'svg') {
      await setFrozen(page, true);
      const preShot = await screenshot(page, directory, 'gpu-pre-switch.png');
      preGpuShot = preShot.name;
      const preState = await page.evaluate(() => ({active: window.__mera.activeRenderer,
        dataset: document.documentElement.dataset.meraRenderer}));
      if (preState.active === 'svg') {
        await assertTransparentBackground(page, preShot.png);
        preGpuFrozen = true;
        preGpuImage = preShot.png;
      } else {
        preGpuShot = null;
      }
    }
    await startSwitchWatch(page);
    await waitForGpu(page);
    await assertPrebuiltAtlas(page, opened, '主 GPU 用例');
    const gpuShot = await screenshot(page, directory, 'gpu-active.png');
    const gpuPixels = await assertTransparentBackground(page, gpuShot.png);
    const gpuState = await assertGpuActive(page);
    const drawsBefore = await drawCount(page);
    await raf(page, 3);
    const drawsAfter = await drawCount(page);
    assert(drawsAfter.drawElements > drawsBefore.drawElements || drawsAfter.drawArrays > drawsBefore.drawArrays,
      `WebGL2 已显示但 draw 调用没有继续: ${JSON.stringify({drawsBefore, drawsAfter})}`);
    const switchFrames = await stopSwitchWatch(page);
    const gapFrames = switchFrames.filter(frame => frame.stageHidden && frame.canvasHidden);
    assert.equal(gapFrames.length, 0, `渲染器切换出现双方都隐藏的帧: ${JSON.stringify(gapFrames.slice(0, 4))}`);
    const switchEvents = await readRendererEvents(page);
    const gpuEvent = switchEvents.renderer.find(event => event.renderer === 'gpu');
    assert(gpuEvent, `切换到 GPU 没有派发 mera-renderer: ${JSON.stringify(switchEvents.renderer)}`);
    const gpuReadyAt = gpuEvent.at;
    // 首帧同姿态冻结对照优先；如果切换已发生在实时拖动中，退回到 ready 截图与切换后截图的轮廓对照。
    const silhouette = alphaCompare(preGpuImage ?? readyShot.png, gpuShot.png);
    const silhouetteKind = preGpuImage ? 'frozen-same-state' : 'ready-vs-gpu-after-touch';
    assert(silhouette.iou >= 0.82,
      `SVG→GPU 可见轮廓变化过大（${silhouetteKind}, IoU=${silhouette.iou}）: ${JSON.stringify(silhouette)}`);
    assert(silhouette.areaRatio >= 0.85 && silhouette.areaRatio <= 1.18,
      `SVG→GPU 可见面积变化过大（${silhouetteKind}）: ${JSON.stringify(silhouette)}`);
    if (preGpuFrozen) assert.equal(readyState.renderer, 'svg', '首帧 ready 时 dataset.meraRenderer 不是 svg');
    await setFrozen(page, false);
    await raf(page, 2);

    // GPU 生效后重新做完整头/双爪真实拖动；此时测量网格形变而非 SVG DOM。
    const postHead = await runGesture(page, session, {
      kind: 'head', nominal: [430, 316], label: 'head-after-gpu', directory, seed: 4, duringShot: 'gpu-head-active.png',
    });
    checkPointerBasics(postHead, 'head');
    assert.equal(postHead.metrics.baselineRenderer, 'gpu', 'GPU 阶段头部拖动前渲染器不是 gpu');
    assert.equal(postHead.metrics.css.invalid, 0, 'GPU 阶段头部拖动出现被拒 CSS 写入');
    assert(postHead.metrics.mesh.body && postHead.metrics.mesh.body.delta > 1.5,
      `GPU 阶段头部拖动没有带动身体: ${JSON.stringify(postHead.metrics.mesh.body)}`);
    const postPaws = [];
    for (const [kind, nominal, seed] of [['paw-left', [269, 750], 6], ['paw-right', [457, 768], 7]]) {
      const result = await runGesture(page, session, {
        kind, nominal, label: `${kind}-after-gpu`, directory, seed, duringShot: `gpu-${kind}-active.png`,
      });
      checkPointerBasics(result, kind);
      assert.equal(result.metrics.baselineRenderer, 'gpu', `${kind}: GPU 阶段拖动前不是 gpu`);
      assert.equal(result.metrics.css.invalid, 0, `${kind}: GPU 阶段出现被拒 CSS 写入`);
      const limb = result.metrics.mesh.limbs;
      assert(limb && limb.peak >= 6, `${kind}: GPU 阶段爪子没有足够形变: ${JSON.stringify(limb)}`);
      postPaws.push(resultSummary(result));
    }
    const gpuAfterTouch = await assertGpuActive(page, {label: 'GPU 触控后'});
    const activeShot = await screenshot(page, directory, 'gpu-after-touch.png');
    await assertTransparentBackground(page, activeShot.png);

    // 同页切换 dataset.theme：角色像素必须不随宿主明暗主题变化，透明背景仍成立。
    await setFrozen(page, true);
    const lightShot = await screenshot(page, directory, 'gpu-light.png');
    const lightPixels = await assertTransparentBackground(page, lightShot.png);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await raf(page, 3);
    const darkShot = await screenshot(page, directory, 'gpu-dark.png');
    const darkPixels = await assertTransparentBackground(page, darkShot.png);
    const themeCompare = alphaCompare(lightShot.png, darkShot.png);
    assert(themeCompare.imageDiff.ratio <= 0.002, `同页主题切换改变了角色像素: ${JSON.stringify(themeCompare.imageDiff)}`);
    const composites = {
      light: await writeComposites(lightShot.png, directory, 'gpu-light'),
      dark: await writeComposites(darkShot.png, directory, 'gpu-dark'),
    };
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await raf(page, 2);
    await setFrozen(page, false);

    // 上下文丢失：必须自动回退 SVG、继续可触摸，随后恢复 GPU。
    const beforeLoss = await inspectGpu(page);
    await page.evaluate(() => {
      const canvas = document.getElementById('gpuStage');
      const gl = canvas.getContext('webgl2');
      const extension = gl?.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('WEBGL_lose_context 不可用');
      window.__qaLost = {canvas, extension, events: []};
      for (const type of ['webglcontextlost', 'webglcontextrestored']) {
        canvas.addEventListener(type, event => {
          window.__qaLost.events.push({type, prevented: event.defaultPrevented, at: performance.now()});
        });
      }
      extension.loseContext();
    });
    await waitForSvg(page);
    const lost = await inspectGpu(page);
    assert.equal(lost.activeRenderer, 'svg');
    assert.equal(lost.stage.hidden, false);
    assert.equal(lost.canvas.hidden, true);
    assert(lost.diagnostics?.contextLost, 'WebGL2 上下文丢失后 diagnostics.contextLost 未置位');
    const lostShot = await screenshot(page, directory, 'gpu-lost-svg.png');
    const lostPixels = await assertTransparentBackground(page, lostShot.png);
    const lostGesture = await runGesture(page, session, {
      kind: 'head', nominal: [380, 300], label: 'head-after-context-loss', directory, seed: 8,
    });
    checkPointerBasics(lostGesture, 'head');
    assert.equal(lostGesture.metrics.baselineRenderer, 'svg');
    assertSvgPose(lostGesture, 'context loss SVG 回退');
    const lostEvents = await page.evaluate(() => window.__qaLost.events.slice());
    assert(lostEvents.some(event => event.type === 'webglcontextlost' && event.prevented),
      '应用没有取消 webglcontextlost 默认动作，无法恢复');

    await page.evaluate(() => window.__qaLost.extension.restoreContext());
    await waitForGpu(page);
    const restored = await assertGpuActive(page, {label: '上下文恢复后'});
    const restoredPrebuilt = await assertPrebuiltAtlas(page, opened, '上下文恢复后');
    assert.equal(restored.diagnostics.restoreCount, beforeLoss.diagnostics.restoreCount + 1,
      `restoreCount 未增加: ${JSON.stringify({before: beforeLoss.diagnostics.restoreCount, after: restored.diagnostics.restoreCount})}`);
    const restoredShot = await screenshot(page, directory, 'gpu-restored.png');
    const restoredPixels = await assertTransparentBackground(page, restoredShot.png);
    const restoredGesture = await runGesture(page, session, {
      kind: 'head', nominal: [360, 286], label: 'head-after-restore', directory, seed: 9,
    });
    checkPointerBasics(restoredGesture, 'head');
    assert.equal(restoredGesture.metrics.baselineRenderer, 'gpu');
    assert(restoredGesture.metrics.mesh.body && restoredGesture.metrics.mesh.body.delta > 1.5,
      '恢复 GPU 后触摸没有带动身体');
    const restoredEvents = await page.evaluate(() => window.__qaLost.events.slice());
    assert(restoredEvents.some(event => event.type === 'webglcontextrestored'), '没有收到 webglcontextrestored');
    const endState = await inspectGpu(page);
    assert.equal(endState.activeRenderer, 'gpu');
    const events = await readRendererEvents(page);
    assert.equal(events.ready.length, 1, `mera-ready 应只派发一次，实际 ${events.ready.length}`);
    assert.equal(ready.all.length, 1, '首帧 ready 事件重复');
    const rendererSequence = events.renderer.map(event => event.renderer);
    assert(rendererSequence.includes('gpu') && rendererSequence.includes('svg'),
      `mera-renderer 事件未覆盖 GPU/SVG 切换: ${JSON.stringify(rendererSequence)}`);
    await assertNoPageIssues(opened, 'gpu');
    return {
      readyMs: ready.at, readyWasGpu, quickGesture: resultSummary(quick),
      gpuReadyAt, gpuWaitMs: round(Math.max(0, gpuReadyAt - ready.at)), gpuEventBeforeReady: gpuReadyAt < ready.at,
      gpuState, drawsBefore, drawsAfter, switchWatchFrames: switchFrames.length, gapFrames: gapFrames.length,
      silhouette, silhouetteKind, head: resultSummary(postHead), paws: postPaws,
      gpuAfterTouch, themeCompare, composites,
      contextLoss: {
        beforeLossRestoreCount: beforeLoss.diagnostics.restoreCount,
        lostRenderer: lost.activeRenderer, lostGesture: resultSummary(lostGesture),
        restoredRestoreCount: restored.diagnostics.restoreCount,
        restoredGesture: resultSummary(restoredGesture),
        restoredGpuAtlas: restoredPrebuilt.datasetGpuAtlas,
        events: lostEvents, rendererSequence, readyEvents: events.ready.length,
      },
      shots: {ready: readyShot.name, preSwitch: preGpuShot, gpu: gpuShot.name, afterTouch: activeShot.name,
        light: lightShot.name, dark: darkShot.name, lost: lostShot.name, restored: restoredShot.name},
      readyPixels: readyPixels.stats, gpuPixels: gpuPixels.stats, lostPixels: lostPixels.stats,
      restoredPixels: restoredPixels.stats, browserAnnotations: opened.warnings,
      assetLoad: gpuState.assetLoad,
    };
  } catch (error) {
    error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
    throw error;
  } finally {
    await opened.context.close();
  }
}

// ---------------------------------------------------------------------------
// 深色主题用例：默认走 Android 宿主的 GPU URL；也可用 MERA_QA_THEME_RENDERER=svg 降本
// ---------------------------------------------------------------------------
async function runTheme({browser, bundle, directory}) {
  const renderer = process.env.MERA_QA_THEME_RENDERER === 'svg' ? 'svg' : 'gpu';
  const opened = await openPetPage(browser, bundle, {theme: 'dark', renderer, gpuAtlas: renderer === 'gpu' ? 'prebuilt' : null});
  try {
    const {page} = opened;
    const ready = await waitReady(page);
    assert(ready.at <= READY_LIMIT_MS, `深色主题首帧 ready 超过 Android 10 s 预算：${ready.at} ms`);
    const initial = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      renderer: document.documentElement.dataset.meraRenderer ?? null,
      active: window.__mera.activeRenderer,
      isReady: document.documentElement.classList.contains('is-ready'),
    }));
    assert.equal(initial.theme, 'dark', '?theme=dark 没有写入 html[data-theme]');
    await raf(page, 2);
    const readyShot = await screenshot(page, directory, 'theme-dark-ready.png');
    const readyPixels = await assertTransparentBackground(page, readyShot.png);
    await page.evaluate(installProbeToolsInPage);
    const session = await opened.context.newCDPSession(page);

    const quick = await runGesture(page, session, {
      kind: 'head', nominal: [360, 300], label: 'head-at-ready', directory, seed: 11,
    });
    checkPointerBasics(quick, 'head');
    assert.equal(quick.metrics.css.invalid, 0, '深色首帧拖动出现被拒 CSS 写入');
    if (quick.metrics.baselineRenderer === 'svg' && quick.metrics.renderer === 'svg') assertSvgPose(quick, '深色首帧 SVG 拖动');

    if (renderer === 'gpu') {
      await waitForGpu(page);
      await assertPrebuiltAtlas(page, opened, '深色 GPU 用例');
    } else {
      await assertSurface(page, 'svg');
    }
    await setFrozen(page, true);
    const finalShot = await screenshot(page, directory, `theme-dark-${renderer}.png`);
    const finalPixels = await assertTransparentBackground(page, finalShot.png);
    const themeToggle = await (async () => {
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await raf(page, 3);
      const lightShot = await screenshot(page, directory, `theme-${renderer}-light-toggle.png`);
      const lightPixels = await assertTransparentBackground(page, lightShot.png);
      const compare = alphaCompare(finalShot.png, lightShot.png);
      assert(compare.imageDiff.ratio <= 0.002, `深/浅主题切换改变了角色像素: ${JSON.stringify(compare.imageDiff)}`);
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await raf(page, 2);
      return {compare, lightShot: lightShot.name, lightPixels: lightPixels.stats, lightPng: lightShot.png};
    })();
    const composites = {
      dark: await writeComposites(finalShot.png, directory, `theme-dark-${renderer}`),
      light: await writeComposites(themeToggle.lightPng, directory, `theme-${renderer}-light`),
    };
    await setFrozen(page, false);
    await raf(page, 2);

    if (renderer === 'gpu') {
      const state = await assertGpuActive(page, {label: '深色 GPU'});
      const head = await runGesture(page, session, {
        kind: 'head', nominal: [410, 312], label: 'head-dark-gpu', directory, seed: 12, duringShot: 'theme-dark-head-active.png',
      });
      checkPointerBasics(head, 'head');
      assert.equal(head.metrics.baselineRenderer, 'gpu');
      assert(head.metrics.mesh.body && head.metrics.mesh.body.delta > 1.5, '深色 GPU 头部拖动没有带动身体');
      const paw = await runGesture(page, session, {
        kind: 'paw-left', nominal: [269, 750], label: 'paw-dark-gpu', directory, seed: 13,
      });
      checkPointerBasics(paw, 'paw-left');
      assert(paw.metrics.mesh.limbs && paw.metrics.mesh.limbs.peak >= 6, '深色 GPU 爪子拖动形变不足');
      assert.equal(paw.metrics.css.invalid, 0);
      await assertGpuActive(page, {label: '深色 GPU 触控后'});
      const events = await readRendererEvents(page);
      assert.equal(events.ready.length, 1, '深色主题 mera-ready 应只派发一次');
      await assertPrebuiltAtlas(page, opened, '深色 GPU 触控后');
      await assertNoPageIssues(opened, 'theme');
      const {lightPng: _lightPng, ...themeReport} = themeToggle;
      return {
        renderer, readyMs: ready.at, initial, quick: resultSummary(quick),
        themeToggle: themeReport, composites, gpu: state, head: resultSummary(head), paw: resultSummary(paw),
        shots: {ready: readyShot.name, final: finalShot.name, headActive: 'theme-dark-head-active.png'},
        readyPixels: readyPixels.stats, finalPixels: finalPixels.stats, browserAnnotations: opened.warnings,
      };
    }

    const head = await runGesture(page, session, {
      kind: 'head', nominal: [410, 312], label: 'head-dark-svg', directory, seed: 12,
    });
    checkPointerBasics(head, 'head');
    assertSvgPose(head, '深色 SVG 头部');
    const paw = await runGesture(page, session, {
      kind: 'paw-left', nominal: [269, 750], label: 'paw-dark-svg', directory, seed: 13,
    });
    checkPointerBasics(paw, 'paw-left');
    assert.equal(paw.metrics.css.invalid, 0);
    assert(paw.metrics.mesh.limbs && paw.metrics.mesh.limbs.peak >= 6, '深色 SVG 爪子拖动形变不足');
    await assertNoPageIssues(opened, 'theme');
    const {lightPng: _lightPng, ...themeReport} = themeToggle;
    return {
      renderer, readyMs: ready.at, initial, quick: resultSummary(quick), themeToggle: themeReport, composites,
      head: resultSummary(head), paw: resultSummary(paw),
      shots: {ready: readyShot.name, final: finalShot.name},
      readyPixels: readyPixels.stats, finalPixels: finalPixels.stats, browserAnnotations: opened.warnings,
    };
  } catch (error) {
    error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
    throw error;
  } finally {
    await opened.context.close();
  }
}

// ---------------------------------------------------------------------------
// 启动失败回退：WebGL2 创建不可用 + 运行时纹理生成失败（如候选仍走运行时生成）
// ---------------------------------------------------------------------------
async function runFallback({browser, bundle, directory}) {
  const result = {};

  // A. WebGL2 上下文创建失败：显式 renderer=gpu 也必须保持首帧可用并回退 SVG。
  {
    const opened = await openPetPage(browser, bundle, {theme: 'light', renderer: 'gpu', gpuAtlas: 'prebuilt', blockWebGL2: true});
    try {
      const {page} = opened;
      const ready = await waitReady(page);
      assert(ready.at <= READY_LIMIT_MS, `WebGL2 不可用时首帧 ready 超过 10 s：${ready.at} ms`);
      await raf(page, 3);
      const state = await page.evaluate(() => ({
        active: window.__mera.activeRenderer,
        dataset: document.documentElement.dataset.meraRenderer,
        isReady: document.documentElement.classList.contains('is-ready'),
        blocked: window.__qa.gl.blocked, contexts: window.__qa.gl.contexts,
        draws: window.__qa.gl.drawElements + window.__qa.gl.drawArrays,
        assetLoading: !document.getElementById('assetLoading').hasAttribute('hidden'),
        faultCount: window.__qa.faults.blobDecodeFailures,
      }));
      assert.equal(state.active, 'svg', `WebGL2 不可用时没有回退 SVG: ${JSON.stringify(state)}`);
      assert.equal(state.dataset, 'svg', `WebGL2 不可用时 dataset.meraRenderer=${state.dataset}`);
      assert(state.blocked > 0, '没有观察到 WebGL2 getContext 被禁止');
      assert.equal(state.draws, 0, 'WebGL2 不可用时不应有 draw 调用');
      assert.equal(state.assetLoading, false, '回退后 loading 仍阻塞交互');
      await assertSurface(page, 'svg');
      const shot = await screenshot(page, directory, 'fallback-blocked-ready.png');
      const info = await assertTransparentBackground(page, shot.png);
      await page.evaluate(installProbeToolsInPage);
      const session = await opened.context.newCDPSession(page);
      const head = await runGesture(page, session, {
        kind: 'head', nominal: [380, 300], label: 'head-webgl-blocked', directory, seed: 14,
      });
      checkPointerBasics(head, 'head');
      assertSvgPose(head, 'WebGL2 不可用回退');
      const events = await readRendererEvents(page);
      assert.equal(events.ready.length, 1, 'WebGL2 不可用回退后 mera-ready 重复');
      await assertNoPageIssues(opened, 'fallback/blocked');
      result.webglBlocked = {
        readyMs: ready.at, state, head: resultSummary(head), shot: shot.name, pixels: info.stats,
        readyEvents: events.ready.length, rendererEvents: events.renderer.map(event => event.renderer),
      };
    } catch (error) {
      error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
      throw error;
    } finally {
      await opened.context.close();
    }
  }

  // B. 运行时纹理生成失败。只用 blob: 解码故障；若最终包改为预烘焙而根本不走该路径，
  // 记录 injected=false，不把它伪装成已验证的启动失败回退。
  {
    const opened = await openPetPage(browser, bundle, {theme: 'light', renderer: 'gpu', gpuAtlas: 'prebuilt', failBlobDecode: true});
    try {
      const {page} = opened;
      const ready = await waitReady(page);
      assert(ready.at <= READY_LIMIT_MS, `纹理生成失败注入时首帧 ready 超过 10 s：${ready.at} ms`);
      let observed = 'pending';
      const until = Date.now() + 20_000;
      while (Date.now() < until) {
        const stage = await page.evaluate(() => ({
          failures: window.__qa.faults.blobDecodeFailures,
          active: window.__mera.activeRenderer,
          renderer: document.documentElement.dataset.meraRenderer,
          datasetReady: document.documentElement.dataset.meraReady,
        }));
        if (stage.failures > 0) { observed = 'injected'; break; }
        if (stage.active === 'gpu') { observed = 'gpu-before-injection'; break; }
        await delay(150);
      }
      if (observed === 'pending') {
        await assertNoPageIssues(opened, 'fallback/generation');
        result.generationFailure = {
          skipped: true,
          reason: '没有观测到 blob 纹理解码路径；候选可能使用预烘焙资源，注入未触发',
          diagnostics: await pageDigest(page),
        };
      } else if (observed === 'gpu-before-injection') {
        await assertNoPageIssues(opened, 'fallback/generation');
        result.generationFailure = {
          skipped: true,
          reason: '候选在注入触发前已切换 GPU（资源不依赖 blob 解码）；注入未触发',
          diagnostics: await pageDigest(page),
        };
      } else {
        // 让 prepareGPU 的 catch/finally 收尾。
        let failedState = null;
        const failedUntil = Date.now() + 20_000;
        while (Date.now() < failedUntil) {
          failedState = await page.evaluate(() => ({
            active: window.__mera.activeRenderer,
            dataset: document.documentElement.dataset.meraRenderer,
            failures: window.__qa.faults.blobDecodeFailures,
            assets: window.__mera.assetLoadState,
            status: document.getElementById('rendererStatus')?.textContent ?? '',
            errors: window.__qa.unhandled.slice(),
          }));
          if (failedState.active === 'svg' && (failedState.assets?.error || /不可用|回退/.test(failedState.status))) break;
          await delay(150);
        }
        assert.equal(failedState.active, 'svg', `纹理生成失败后没有回退 SVG: ${JSON.stringify(failedState)}`);
        await assertSurface(page, 'svg');
        const shot = await screenshot(page, directory, 'fallback-generation-ready.png');
        const info = await assertTransparentBackground(page, shot.png);
        await page.evaluate(installProbeToolsInPage);
        const session = await opened.context.newCDPSession(page);
        const head = await runGesture(page, session, {
          kind: 'head', nominal: [372, 296], label: 'head-generation-failed', directory, seed: 15,
        });
        checkPointerBasics(head, 'head');
        assertSvgPose(head, '纹理生成失败回退');
        const events = await readRendererEvents(page);
        assert.equal(events.ready.length, 1, '生成失败回退后 mera-ready 重复');
        await assertNoPageIssues(opened, 'fallback/generation');
        result.generationFailure = {
          skipped: false, readyMs: ready.at, failedState, head: resultSummary(head), shot: shot.name,
          pixels: info.stats, readyEvents: events.ready.length,
        };
      }
    } catch (error) {
      error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
      throw error;
    } finally {
      await opened.context.close();
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 头像独立：宿主 URL 是 embed=avatar&renderer=svg；不进入宠物 GPU / 主题路径
// ---------------------------------------------------------------------------
async function runAvatar({browser, bundle, directory}) {
  const opened = await openPage(browser, {
    bundle,
    params: {embed: 'avatar', renderer: 'svg'},
    viewport: {width: 160, height: 160}, dpr: 2.8125,
  });
  try {
    const {page} = opened;
    const ready = await waitReady(page);
    const initial = await page.evaluate(() => ({
      ready: document.documentElement.dataset.meraReady,
      avatarReady: document.documentElement.dataset.meraAvatarReady,
      renderer: document.documentElement.dataset.meraRenderer ?? null,
      active: window.__mera.activeRenderer,
      isReady: document.documentElement.classList.contains('is-ready'),
      avatar: {...window.__mera.avatar},
      styles: {
        html: getComputedStyle(document.documentElement).backgroundColor,
        body: getComputedStyle(document.body).backgroundColor,
      },
      hud: getComputedStyle(document.getElementById('hud')).display,
      panel: getComputedStyle(document.getElementById('panel')).display,
      stage: document.getElementById('stage').hasAttribute('hidden'),
      canvas: document.getElementById('gpuStage').hasAttribute('hidden'),
    }));
    assert.equal(initial.ready, 'true');
    assert.equal(initial.avatarReady, 'true', '头像缺少 dataset.meraAvatarReady');
    assert(initial.isReady, '头像未添加 is-ready');
    assert.equal(initial.active, 'svg', '头像默认渲染器变了');
    assert.equal(initial.avatar.hasArt, true, '头像真实美术资源未加载');
    assert.equal(initial.avatar.requested, 'idle');
    assert.equal(initial.stage, false, '头像舞台不可见');
    assert.equal(initial.canvas, true, '头像意外显示了 GPU canvas');
    assert.equal(initial.hud, 'none');
    assert.equal(initial.panel, 'none');
    await raf(page, 2);
    const readyShot = await screenshot(page, directory, 'avatar-ready.png');
    const readyInfo = await assertTransparentBackground(page, readyShot.png, {minArea: 1_000, label: 'embed-avatar'});
    await page.evaluate(() => { window.__mera.state.frozen = false; });
    const states = {};
    for (const state of ['working', 'happy', 'idle']) {
      const changed = await page.evaluate(state => {
        window.meraAvatarSetState(state);
        window.__mera.render(1000);
        const display = selector => getComputedStyle(document.querySelector(selector)).display;
        return {state, applied: window.__mera.avatar.active,
          limbs: display('#stage [data-part="limbs"]'),
          laptop: display('#stage [data-avatar-prop="laptop"]'),
          typing: display('#stage [data-avatar-prop="typing-paws"]')};
      }, state);
      await raf(page, 2);
      states[state] = changed;
      if (state === 'working') {
        assert.equal(changed.applied, 'working');
        assert.notEqual(changed.laptop, 'none', 'working 时笔记本不可见');
        assert.notEqual(changed.typing, 'none', 'working 时打字爪不可见');
        assert.equal(changed.limbs, 'none', 'working 时原休息爪未隐藏');
        const shot = await screenshot(page, directory, 'avatar-working.png');
        const info = await assertTransparentBackground(page, shot.png, {minArea: 1_000, label: 'embed-avatar working'});
        states.working.pixels = info.stats;
        states.working.shot = shot.name;
      }
      if (state === 'idle') {
        assert.equal(changed.applied, 'idle');
        assert.equal(changed.laptop, 'none', 'idle 时笔记本未隐藏');
        assert.equal(changed.typing, 'none', 'idle 时打字爪未隐藏');
        assert.notEqual(changed.limbs, 'none', 'idle 时休息爪未恢复');
        const shot = await screenshot(page, directory, 'avatar-idle.png');
        const info = await assertTransparentBackground(page, shot.png, {minArea: 1_000, label: 'embed-avatar idle'});
        states.idle.pixels = info.stats;
        states.idle.shot = shot.name;
      }
    }
    const events = await page.evaluate(() => ({
      ready: window.__qa.readyEvents.length,
      renderer: window.__qa.rendererEvents.map(event => event.renderer),
      active: window.__mera.activeRenderer,
      avatarReady: document.documentElement.dataset.meraAvatarReady,
    }));
    assert.equal(events.ready, 1, '头像 mera-ready 应只派发一次');
    assert.equal(events.active, 'svg');
    assert.equal(events.avatarReady, 'true');
    await assertNoPageIssues(opened, 'avatar');
    return {
      readyMs: ready.at, initial, states, events,
      shots: {ready: readyShot.name, working: states.working.shot, idle: states.idle.shot},
      readyPixels: readyInfo.stats, browserAnnotations: opened.warnings,
    };
  } catch (error) {
    error.message += `\n页面摘要: ${JSON.stringify(await pageDigest(opened.page)).slice(0, 1800)}`;
    throw error;
  } finally {
    await opened.context.close();
  }
}

const RUNNERS = {css: runCss, gpu: runGpu, theme: runTheme, fallback: runFallback, avatar: runAvatar};

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.error('用法: node tools/check-pet-embed.cjs <输出目录> [all|' + CASES.join('|') + ']...');
    process.exitCode = 2;
    return;
  }
  const directory = path.resolve(args.shift());
  const requested = args.length ? args : ['all'];
  const selection = CASES.filter(name => requested.includes('all') || requested.includes(name));
  if (!selection.length || requested.some(name => name !== 'all' && !CASES.includes(name))) {
    console.error(`未知用例: ${requested.join(' ')}；可用: all|${CASES.join('|')}`);
    process.exitCode = 2;
    return;
  }
  const bundle = path.resolve(process.env.MERA_QA_BUNDLE || path.join(ROOT, 'dist/mera-lab.html'));
  const prebuiltSource = path.resolve(process.env.MERA_QA_PREBUILT || path.join(ROOT, 'dist/gpu-atlas-prebuilt.js'));
  const bundleBytes = await fs.readFile(bundle);
  const needsPrebuilt = selection.some(name => ['gpu', 'theme', 'fallback'].includes(name));
  await fs.mkdir(directory, {recursive: true});
  let layout = null;
  if (needsPrebuilt) {
    try {
      await fs.access(prebuiltSource);
    } catch {
      console.error(`缺少预烘焙图集脚本: ${prebuiltSource}`);
      console.error('Android 正式路径默认要求 gpuAtlas=prebuilt；请先构建 dist/gpu-atlas-prebuilt.js，或用 MERA_QA_PREBUILT 指定。');
      process.exitCode = 2;
      return;
    }
    // 复制成 Android assets/mera 的同目录布局，使用 file:// 原样加载 classic script。
    const layoutDir = path.join(directory, 'apk-layout');
    await fs.mkdir(layoutDir, {recursive: true});
    const html = path.join(layoutDir, 'mera-lab.html');
    const script = path.join(layoutDir, 'gpu-atlas-prebuilt.js');
    await fs.copyFile(bundle, html);
    await fs.copyFile(prebuiltSource, script);
    const prebuiltBytes = await fs.readFile(script);
    layout = {
      directory: layoutDir, html, script,
      bundleSha256: sha256(await fs.readFile(html)), prebuiltSha256: sha256(prebuiltBytes),
      prebuiltBytes: prebuiltBytes.length,
    };
  }
  const caseBundle = name => layout && ['gpu', 'theme', 'fallback'].includes(name) ? layout.html : bundle;
  const report = {
    suite: 'mera-pet-embed',
    startedAt: new Date().toISOString(),
    bundle: {path: bundle, bytes: bundleBytes.length, sha256: sha256(bundleBytes)},
    prebuilt: layout ? {source: prebuiltSource, bytes: layout.prebuiltBytes, sha256: layout.prebuiltSha256} : null,
    apkLayout: layout ? {directory: layout.directory, html: layout.html, script: layout.script} : null,
    environment: {
      host: process.platform + ' ' + process.arch,
      viewport: VIEWPORT, deviceScaleFactor: DPR,
      androidAssetLayout: 'mera-lab.html + gpu-atlas-prebuilt.js 同目录，file:// 加载',
      note: '无头 Chromium + SwiftShader；首帧/GPU 时间与 rAF 是通道参考，不是真机 Adreno WebView 结果。',
    },
    cases: [],
  };
  let browser;
  try {
    browser = await launchChromium();
    report.environment.browser = browser.version();
    for (const name of selection) {
      const started = Date.now();
      console.log(`\n=== ${name} ===`);
      try {
        const activeBundle = caseBundle(name);
        const data = await RUNNERS[name]({browser, bundle: activeBundle, directory});
        const durationMs = Date.now() - started;
        report.cases.push({name, ok: true, durationMs, bundle: activeBundle, data});
        console.log(`[${name}] PASS ${durationMs} ms`);
      } catch (error) {
        const durationMs = Date.now() - started;
        report.cases.push({name, ok: false, durationMs, bundle: caseBundle(name), error: error.message, stack: error.stack});
        console.error(`[${name}] FAIL ${durationMs} ms: ${error.message}`);
      }
    }
  } finally {
    if (browser) await browser.close();
    report.finishedAt = new Date().toISOString();
    report.ok = report.cases.length > 0 && report.cases.every(item => item.ok);
    const reportFile = path.join(directory, 'report.json');
    await fs.writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
    console.log(`\n报告: ${reportFile}`);
    for (const item of report.cases) console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.error ? ' — ' + item.error.split('\n')[0] : ''}`);
    if (!report.ok) process.exitCode = 1;
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
