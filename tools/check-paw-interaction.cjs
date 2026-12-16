#!/usr/bin/env node
'use strict';

// Pure Node: node tools/check-paw-interaction.cjs /tmp/mera-paw unit bundle
// After obtaining the exclusive Chromium window: ... /tmp/mera-paw [svg gpu]
// No mode arguments runs unit, bundle, SVG and then GPU, all sequentially.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');

const repo = path.resolve(__dirname, '..');
const names = ['unit', 'bundle', 'svg', 'gpu'];
const allNames = [...names, 'sim-js', 'tuning-baseline', 'tuning-svg', 'tuning-gpu'];
const points = { left: [271, 768], right: [457, 768], head: [375, 310], tail: [806, 523] };
const inputEvents = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'];
const dimensions = { width: 390, height: 844 };
const meters = ['enjoy', 'shy', 'anger', 'grab', 'pull'];
const nearZero = 0.04;

function checkBundle(bytes) {
  const html = bytes.toString('utf8');
  assert(bytes.length < 2 * 1024 ** 2, `离线包超过 2 MiB：${bytes.length} B`);
  assert(!/data:image\/png|iVBORw0KGgo/i.test(html), '仍内嵌 PNG');
  const raw = html.match(/<script\b(?=[^>]*\bid=["']mera-assets["'])[^>]*>([\s\S]+?)<\/script>/i)?.[1];
  assert(raw, '缺少离线资源表');
  const assets = JSON.parse(raw);
  for (const required of ['assets/parts/limbs.svg', 'assets/parts/hit.json', 'assets/gpu/manifest.json', 'assets/expression/atlas.json']) {
    assert(assets[required], `缺少离线资源 ${required}`);
  }
  assert(!Object.keys(assets).some(key => /\.png$/i.test(key)), '资源表仍含 PNG');
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function bounded(state) {
  for (const key of meters) assert(Number.isFinite(state[key]) && state[key] >= 0 && state[key] <= 1.001,
    `${key} 失去有限、归一化范围：${state[key]}`);
}
const peak = (seq, read) => Math.max(...seq.map(read));
const readMeter = key => snapshot => snapshot.paw[key];

// Measured about the rest baseline, along the actual pull axis. Merely
// translating the whole paw back (or snapping instantly) cannot pass.
function rebound(samples, { snap = 0.5, swing = 0.35, settled = 1.5 } = {}) {
  assert(samples.length >= 12 && samples.every(s => [s.t, s.offset].every(Number.isFinite)), '回弹样本不足或非有限');
  assert(samples.every((s, i) => i === 0 || s.t > samples[i - 1].t), '回弹采样时间不单调');
  assert(samples[0].offset > snap, '松手后第一帧立即归零或反向');
  const extremes = [];
  for (const { t, offset } of samples) {
    if (Math.abs(offset) < swing) continue;
    if (Math.sign(offset) !== Math.sign(extremes.at(-1)?.offset)) extremes.push({ t, offset });
    else if (Math.abs(offset) > Math.abs(extremes.at(-1).offset)) extremes[extremes.length - 1] = { t, offset };
  }
  assert(extremes.length >= 3, `无正→负→正果冻回弹：${JSON.stringify(extremes)}`);
  assert(Math.abs(extremes[1].offset) < extremes[0].offset && extremes[2].offset < Math.abs(extremes[1].offset),
    `回弹峰值未衰减：${JSON.stringify(extremes)}`);
  const last = samples.at(-1).t;
  const remainder = peak(samples.filter(s => last - s.t <= 0.3), s => Math.abs(s.offset));
  assert(remainder < settled, `数秒后脚沿拉伸轴仍残留 ${remainder}`);
  return { extremes, remainder, duration: last - samples[0].t };
}

async function runUnit(record) {
  // Import the real source; no Playwright or simulated copy of its classifier.
  const source = path.join(repo, 'lab/js/paw-reactions.js');
  const { PawReaction, PAW_PULL_LIMITS } = await import(pathToFileURL(source).href);
  const limits = PAW_PULL_LIMITS;
  assert(limits.css > 50 && limits.css < 87 && limits.world > 80 && limits.world < 110 && limits.hold >= 0.16);
  assert.equal(typeof PawReaction, 'function', '缺少 PawReaction 导出');
  const { buildScene } = await import(pathToFileURL(path.join(repo, 'lab/js/scene.js')).href);
  const { DEFAULTS } = await import(pathToFileURL(path.join(repo, 'lab/js/config.js')).href);
  const { resolvePawExpression } = await import(pathToFileURL(path.join(repo, 'lab/js/paw-expression.js')).href);

  function harness(side = 'left', worldPerCss = 2, hz = 60) {
    const paw = new PawReaction();
    const [x, y] = points[side];
    const dt = 1 / hz;
    const sample = (dx, dy, onPaw = true, scale = worldPerCss) =>
      ({ x: x + dx * scale, y: y + dy * scale, cx: x / worldPerCss + dx, cy: y / worldPerCss + dy, onPaw, worldPerCss: scale });
    const advance = (seconds, onPaw) => {
      for (let n = Math.round(seconds * hz); n > 0; n--) { paw.update(dt, { onPaw }); bounded(paw); }
    };
    paw.begin({ ...sample(0, 0), side });
    return { paw, move(dx, dy, onPaw, scale) { paw.move(sample(dx, dy, onPaw, scale)); bounded(paw); }, advance };
  }
  function slowPet(h) {
    for (let i = 0; i < 36; i++) { h.move(10 * Math.sin(i * 0.34), 0); h.advance(0.05, true); }
  }
  for (const side of ['left', 'right']) await record(`unit-pet-${side}`, () => {
    const h = harness(side);
    slowPet(h);
    const holding = Object.fromEntries(meters.map(k => [k, h.paw[k]]));
    assert.equal(h.paw.side, side);
    assert(h.paw.enjoy > 0.12 && h.paw.shy > 0.06 && h.paw.anger < nearZero, JSON.stringify(holding));
    h.paw.release();
    assert.equal(h.paw.active, false);
    h.advance(4, false);
    for (const k of meters) assert(h.paw[k] < nearZero, `release 后仍有 ${k}: ${h.paw[k]}`);
    return holding;
  });
  for (const hz of [20, 60, 144]) for (const worldPerCss of [1, 2.5, 4]) {
    await record(`unit-threshold-${hz}Hz-${worldPerCss}wu`, () => {
      const h = harness('right', worldPerCss, hz);
      for (let i = 0; i < 30; i++) { h.move(i % 2 ? 12 : -12, 0); h.advance(0.05, true); }
      assert(h.paw.anger < nearZero, '快速短程累积路程误触发怒');
      h.move(0, 50, false);
      h.advance(1, false);
      assert(h.paw.anger < nearZero && h.paw.diagnostics.stretchY > 7, '50 CSS 中拉应只软拉伸而不生气');
      h.move(0, 80, false);
      h.advance(limits.hold - 0.04, false);
      assert(h.paw.anger < nearZero, '大拉未持续到门槛先怒');
      h.advance(0.3, false);
      const tug = h.paw.anger;
      if (worldPerCss === 1) assert(tug < nearZero, '低于 world 门槛误触发怒');
      else assert(tug > 0.1, '跨出双门槛并停留后未触发怒');
      h.move(0, 110, false);
      h.advance(0.45, false);
      assert(h.paw.anger > 0.15 && h.paw.active && h.paw.side === 'right', '持续大拉未怒或丢失原侧');
      const acute = h.paw.anger;
      h.paw.release();
      assert.equal(h.paw.active, false);
      assert(h.paw.anger > 0, '普通释放不应硬切怒意');
      h.advance(4, false);
      for (const key of meters) assert(h.paw[key] < nearZero, `${key} 未恢复：${h.paw[key]}`);
      h.paw.reset();
      assert.equal(h.paw.active, false);
      assert(meters.every(k => h.paw[k] === 0), 'reset 未清状态');
      return { tug, acute };
    });
  }
  await record('unit-no-instant-anger-or-threshold-accumulation', () => {
    const h = harness('left', 3, 144);
    h.move(0, 100, false);
    h.advance(0.045, false);
    assert(h.paw.anger < nearZero && h.paw.diagnostics.stretchY > 10, '短促大拉应先软伸而非瞬间爆怒');
    h.move(0, 50, false);
    h.advance(0.25, false);
    for (let i = 0; i < 6; i++) {
      h.move(0, 70, false);
      h.advance(0.105, false);
      h.move(0, 61, false);
      h.advance(0.09, false);
      assert(h.paw.anger < nearZero, '阈值来回穿越被错误累计');
    }
    h.move(0, 87, false);
    h.advance(0.145, false);
    assert(h.paw.anger < nearZero);
    h.advance(0.32, false);
    assert(h.paw.anger > 0.2);
    return { angerAfterHold: h.paw.anger };
  });
  for (const quality of [0.7, 1, 1.8]) for (const side of ['left', 'right']) {
    await record(`unit-jelly-${side}-${quality}`, () => {
      const defs = require('../lab/assets/gpu/manifest.json').parts;
      const { items } = buildScene(['body', 'limbs'].map(id => ({ id, bounds: defs[id].bounds })), DEFAULTS, quality);
      const mesh = items.find(it => it.id === 'limbs').mesh;
      const h = harness(side);
      function apply() {
        h.paw.apply(mesh, 1 / 60);
        let opposite = 0;
        for (const p of mesh.parts) {
          assert([p.x, p.y, p.px, p.py].every(Number.isFinite), '实际网格出现 NaN/Infinity');
          assert(Math.abs(p.x - p.px) < 1e-8 && Math.abs(p.y - p.py) < 1e-8, '叠加形变污染了 Verlet 历史');
          if ((p.ox < 364) !== (side === 'left')) opposite = Math.max(opposite, Math.hypot(p.x - p.ox, p.y - p.oy));
        }
        assert(opposite < 0.01, `偏移串到另一脚：${opposite}`);
        for (const {a, b, c} of mesh.triangles) {
          const [p, q, r] = [a, b, c].map(i => mesh.parts[i]);
          assert((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0, '拉伸导致网格三角形翻转');
        }
        return h.paw.diagnostics;
      }
      h.move(0, 64, false);
      h.advance(0.4, false);
      const held = apply();
      assert(held.tipSigned > 10 && held.maxOffsetWorld < 100 && held.rootOffsetWorld < held.tipSigned * 0.25,
        `软拉伸梯度/上界不符：${JSON.stringify(held)}`);
      h.paw.release();
      const seq = Array.from({ length: 181 }, (_, i) => {
        h.paw.clear(mesh);
        assert(mesh.parts.every(p => Math.abs(p.x - p.ox) < 1e-7 && Math.abs(p.y - p.oy) < 1e-7), '清除叠加后网格出现累计漂移');
        h.advance(1 / 60, false);
        return { t: i / 60, offset: apply().tipSigned };
      });
      h.paw.reset();
      assert(mesh.parts.every(p => Math.abs(p.x - p.ox) < 1e-7 && Math.abs(p.y - p.oy) < 1e-7), 'reset 未撤回残留叠加');
      return { held, rebound: rebound(seq) };
    });
  }
  await record('unit-expression-pure', () => {
    const mood = Object.freeze({ eyes: 0.15, poutFace: 0, poutEyes: false, poutBlink: 0 });
    const pet = Object.freeze({ enjoy: 0.85, shy: 0.8, anger: 0 });
    const pull = Object.freeze({ enjoy: 0.5, shy: 0.3, anger: 0.9 });
    assert.strictEqual(resolvePawExpression(mood, {}), mood);
    const gentle = resolvePawExpression(mood, pet);
    const strong = resolvePawExpression(mood, pull);
    assert(gentle.pawClosure > 0.5 && gentle.pawBlush > 0.15 && gentle.poutFace === 0);
    assert(strong.pawAnger > 0.75 && strong.pawBlush > gentle.pawBlush && strong.poutFace > 0.8 && strong.eyes < gentle.eyes);
    for (let i = 0; i < 100; i++) {
      assert.deepEqual(resolvePawExpression(mood, pet), gentle);
      assert.deepEqual(resolvePawExpression(mood, pull), strong);
    }
    assert.deepEqual(mood, { eyes: 0.15, poutFace: 0, poutEyes: false, poutBlink: 0 });
    return { gentle, strong };
  });
  await record('unit-rebound-oracle', () => {
    const trace = f => Array.from({ length: 181 }, (_, n) => ({ t: n / 60, offset: f(n / 60) }));
    rebound(trace(t => 20 * Math.exp(-t * 4) * Math.cos(t * 20)));
    for (const invalid of [t => 0, t => 20 * Math.exp(-t), t => 20 * Math.cos(t * 20), t => NaN]) {
      assert.throws(() => rebound(trace(invalid)));
    }
  });
}

// Use the same camera for both backends. Breath is disabled in these test URLs
// (we test zoom through the real slider, not by mutating physics or touch state).
function worldToScreen([x, y]) {
  const { cam } = window.__mera;
  const rect = document.querySelector('.wrap').getBoundingClientRect();
  return [rect.left + (cam.tx + x * cam.s) * rect.width / cam.cw,
    rect.top + (cam.ty + y * cam.s) * rect.height / cam.ch];
}

function initInstrumentation() {
  // Only count calls. Never substitute a canvas/context and do not patch draw.
  const calls = window.qaPawCanvas = { createCanvas: 0, getContext: 0 };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (name, ...args) {
    if (String(name).toLowerCase() === 'canvas') calls.createCanvas++;
    return Reflect.apply(create, this, [name, ...args]);
  };
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...args) {
    calls.getContext++;
    return Reflect.apply(get, this, args);
  };
  // Opt-in for one SVG case. Gate delivered callbacks using real rAF timestamps;
  // this is not a 30-FPS device measurement and does not throttle input events.
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => {
    const since = performance.now();
    function tick(time) {
      if (window.qaPawMinRafMs > 0 && time < since + window.qaPawMinRafMs) raf(tick);
      else callback(time);
    }
    return raf(tick);
  };
}

async function startRecorder(page) {
  await page.evaluate(eventNames => {
    const m = window.__mera;
    const wrap = document.querySelector('.wrap');
    const q = window.qaPaw = { frames: [], events: [], recording: false };
    const rawMood = () => Object.fromEntries(['pout', 'poutFace', 'poutBlink', 'poutEyes', 'eyes'].map(k => [k, m.mood[k]]));
    const state = q.state = (detail = false) => {
      const { pointer: p } = m;
      const paw = m.paw;
      const mood = rawMood();
      const fx = m.eyeRenderState();
      const copy = Object.fromEntries(['active', 'inContact', 'capturedSide', 'side', 'phase', 'enjoy', 'shy', 'anger', 'grab', 'pull', 'expression'].map(k => [k, paw[k]]));
      const mesh = m.scene.items.find(it => it.id === 'limbs').mesh;
      const [left, right] = [[271, 768], [457, 768]].map(([x, y]) => {
        const point = (ox, oy) => {
          const best = mesh.parts.reduce((best, p) => (p.ox - ox) ** 2 + (p.oy - oy) ** 2 < (best.ox - ox) ** 2 + (best.oy - oy) ** 2 ? p : best);
          return [best.x - best.ox, best.y - best.oy];
        };
        return { tip: point(x, y + 17), root: point(x, 702) };
      });
      let inverted = 0, finite = mesh.parts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y));
      for (const {a, b, c} of mesh.triangles) {
        const p = mesh.parts[a], q = mesh.parts[b], r = mesh.parts[c];
        if ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) <= 0) inverted++;
      }
      const node = document.querySelector('[data-expr-runtime="paw-blush"]');
      return { now: performance.now(), t: m.state.t, backend: m.activeRenderer, active: p.active, zone: p.zone, press: p.press, paw: copy,
        tail: m.tailDodge.amount, mood, moodAfterResolve: rawMood(), alpha: fx.alpha,
        limbs: { left, right, finite, inverted }, diagnostics: paw.diagnostics,
        ...(detail ? { svgBlush: node ? { alpha: Number(node.getAttribute('opacity')), transform: node.getAttribute('transform') } : null } : {}) };
    };
    for (const type of eventNames) window.addEventListener(type, e => {
      if (!q.recording || e.pointerType !== 'touch') return;
      const { pointer } = m;
      const rect = wrap.getBoundingClientRect();
      q.events.push({ type: e.type, timestamp: e.timeStamp, trusted: e.isTrusted, x: e.clientX, y: e.clientY,
        wx: pointer.x, wy: pointer.y, captured: wrap.hasPointerCapture(e.pointerId), processed: pointer.id === e.pointerId,
        withinWrap: e.clientX >= rect.left && e.clientX < rect.right && e.clientY >= rect.top && e.clientY < rect.bottom,
        part: m.hitTestAt(pointer.x, pointer.y)?.id ?? null, side: m.paw.side });
    });
    requestAnimationFrame(function tick(time) {
      if (q.recording) q.frames.push({ ...state(), raf: time });
      requestAnimationFrame(tick);
    });
  }, inputEvents);
}

async function waitBoot(page, expected) {
  await page.waitForFunction(() => window.__mera?.scene && !document.getElementById('loading') && !window.__mera.assetLoading,
    null, { timeout: 90000 });
  await page.waitForFunction(() => window.__mera.paw && window.__mera.state.t > 0, null, { timeout: 5000 });
  const boot = await page.evaluate(() => {
    const m = window.__mera;
    const svg = document.getElementById('stage');
    const canvas = document.getElementById('gpuStage');
    const shown = element => !element.hidden && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden' && element.getBoundingClientRect().width > 0;
    const gl = m.activeRenderer === 'gpu' ? canvas.getContext('webgl2') : null;
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return { protocol: location.protocol, mode: m.activeRenderer, svg: shown(svg), canvas: shown(canvas),
      frozenPawSnapshot: Object.isFrozen(m.paw), assets: m.assetLoadState,
      isContextLost: gl?.isContextLost() ?? null, channel: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
      viewport: [innerWidth, innerHeight, devicePixelRatio], gpu: m.gpuRenderer?.diagnostics ?? null };
  });
  assert.deepEqual([boot.protocol, ...boot.viewport, boot.mode], ['file:', 390, 844, 2, expected]);
  assert(boot.frozenPawSnapshot, '脚诊断不是只读快照');
  assert.deepEqual([boot.svg, boot.canvas], [expected === 'svg', expected === 'gpu'], '实际显示的舞台不是请求的后端');
  if (expected === 'gpu') {
    assert.equal(boot.isContextLost, false, '未获取到有效的 WebGL2 上下文');
    assert(boot.assets.generationCount === 1 && boot.assets.total > 1 && boot.assets.done === boot.assets.total && !boot.assets.error,
      `离线纹理生成未完整：${JSON.stringify(boot.assets)}`);
  } else assert.equal(boot.assets.generationCount, 0, '显式 SVG 不应生成纹理');
  return boot;
}

function checkSamples(samples) {
  assert(samples.frames.length > 3, '活跃 rAF 样本不足');
  for (const sample of samples.frames) {
    bounded(sample.paw);
    assert.deepEqual(sample.moodAfterResolve, sample.mood, '表情解析改写基础 mood');
    assert(sample.limbs.finite && sample.limbs.inverted === 0, `实际脚网格非有限或出现 ${sample.limbs.inverted} 个翻转三角`);
  }
  assert(samples.events.every(e => e.trusted), '有非可信触摸');
  for (const start of samples.events.filter(e => e.type === 'pointerdown')) {
    assert(start.processed && start.captured, 'pointerdown 未由场景处理/捕获');
  }
}

async function browserCases(browser, expected, bundle, output, record) {
  const address = pathToFileURL(bundle);
  address.search = new URLSearchParams({ debug: '1', renderer: expected, set: 'breathAmp:0' });
  const context = await browser.newContext({ viewport: dimensions, deviceScaleFactor: 2, hasTouch: true, isMobile: true, offline: true });
  const page = await context.newPage();
  const errors = [];
  const network = [];
  page.on('request', q => { if (/^https?:/i.test(q.url())) network.push(q.url()); });
  page.on('requestfailed', q => errors.push(`${q.failure()?.errorText}: ${q.url()}`));
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', e => { if (e.type() === 'error') errors.push(e.text()); });
  page.on('crash', () => errors.push('页面崩溃'));
  let touch;
  let start;
  let touching = false;
  const send = async (type, p) => {
    if (p) assert(p[0] >= 1 && p[1] >= 1 && p[0] < dimensions.width - 1 && p[1] < dimensions.height - 1, `触点在可用视口外：${p}`);
    await touch.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p[0], y: p[1], id: 1 }] : [] });
    touching = type === 'touchStart' || type === 'touchMove';
  };
  const byWorld = point => page.evaluate(worldToScreen, point);
  async function begin(which) {
    if (which === 'left' || which === 'right') {
      const check = await page.evaluate(({ p }) => ({
        part: window.__mera.hitTestAt(...p)?.id ?? null, side: window.__mera.pawSideAt(...p),
      }), { p: points[which] });
      assert.deepEqual(check, { part: 'limbs', side: which }, '起点未命中实际可见的同侧脚趾');
    }
    start = await byWorld(points[which]);
    await send('touchStart', start);
  }
  const move = (dx, dy) => send('touchMove', [start[0] + dx, start[1] + dy]);
  const current = () => page.evaluate(() => window.qaPaw.state(true));
  const waitIdle = () => page.waitForFunction(() => {
    const { pointer, paw } = window.__mera;
    return !pointer.active && pointer.id === null && pointer.press < 0.04 && !paw.active &&
      Math.max(paw.grab, paw.pull, paw.enjoy, paw.shy, paw.anger) < 0.04;
  }, null, { timeout: 12000 });
  function endSamples() {
    return page.evaluate(() => {
      const q = window.qaPaw;
      q.recording = false;
      return { frames: q.frames, events: q.events };
    });
  }
  const filter = process.env.MERA_QA_PAW_CASES ? new RegExp(process.env.MERA_QA_PAW_CASES) : null;
  async function scenario(name, test) {
    if (filter && !filter.test(`${expected}-${name}`)) return;
    await record(`${expected}-${name}`, async result => {
      await page.evaluate(() => {
        const q = window.qaPaw;
        q.frames = []; q.events = []; q.recording = true;
      });
      try {
        result.data = await test(result);
      } finally {
        if (touching) await send('touchCancel');
        result.samples = await endSamples();
        result.errors = [...errors];
        result.network = [...network];
      }
      checkSamples(result.samples);
      assert.deepEqual(network, [], '单文件离线仍请求 HTTP');
      assert.deepEqual(errors, [], '页面报错');
      return result.data;
    });
  }
  const checkDown = async (part, side) => {
    const e = await page.evaluate(() => window.qaPaw.events.find(e => e.type === 'pointerdown'));
    assert(e?.trusted && e.processed && e.captured && e.part === part && e.side === side, `错误的开始命中：${JSON.stringify(e)}`);
  };
  async function rub(range, period, count) {
    for (let i = 0; i < count; i++) {
      await move(range * Math.sin(i * 2 * Math.PI / period), 0);
      await delay(period === 4 ? 26 : 42);
    }
  }
  const screenshot = name => page.screenshot({ path: path.join(output, `${expected}-${name}.png`), timeout: 20000 });
  async function captureGpuEyes(side) {
    const captured = await page.evaluate(() => {
      const m = window.__mera;
      const gpu = m.gpuRenderer;
      const render = gpu.render;
      let data;
      gpu.render = function (args) {
        const parts = ['face','face-pout','eyes-open','eyes-pout','eyes-closed'];
        const selections = parts.map(id => {
          const item = args.items.find(it => it.id === id);
          const selection = args.expression(item, args);
          return { id, visible: item.visible, frames: selection?.frames.map(({gpu, alpha}) => ({rect: gpu.rect, bounds: gpu.bounds, alpha})) ?? null,
            raw: selection?.frames ?? [] };
        });
        const eye = selections.find(s => s.id === 'eyes-open').raw[0];
        const slots = eye ? [[293, 1100, 281, 111], [1136, 1100, 281, 111]].map(rect => {
          const buffer = document.createElement('canvas');
          [buffer.width, buffer.height] = rect.slice(2);
          buffer.getContext('2d').drawImage(eye.gpu.image, ...rect, 0, 0, buffer.width, buffer.height);
          return buffer.toDataURL('image/png');
        }) : [];
        window.qaPawCanvas.createCanvas -= slots.length;
        window.qaPawCanvas.getContext -= slots.length;
        data = { selections: selections.map(({raw, ...s}) => s), slots };
        return render.call(this, args);
      };
      try { m.render(); } finally { gpu.render = render; }
      return data;
    });
    assert(captured?.slots.length === 2, '未获得实际 GPU 眼部图集');
    const files = await Promise.all(captured.slots.map(async (uri, i) => {
      const file = path.join(output, `gpu-pet-${side}-eyes-slot-${i}.png`);
      await fs.writeFile(file, Buffer.from(uri.split(',')[1], 'base64'));
      return file;
    }));
    return { selections: captured.selections, files };
  }
  async function checkBlush(state, active) {
    const expression = state.paw.expression;
    assert(expression && Number.isFinite(expression.pawBlush ?? 0), '缺少脚表情调试态');
    if (active) assert(expression.pawBlush > 0.08, `脚表情腮红不足：${JSON.stringify(expression)}`);
    else assert((expression.pawBlush ?? 0) < 0.025, '脚表情复位后还有腮红');
    if (expected === 'svg') {
      if (active) assert(state.svgBlush?.alpha > 0.08 && typeof state.svgBlush.transform === 'string' &&
        Math.abs(state.svgBlush.alpha - expression.pawBlush) < 0.09, `SVG 未画实际腮红 ${JSON.stringify(state.svgBlush)}`);
      else assert((state.svgBlush?.alpha ?? 0) < 0.025, 'SVG 残留腮红');
      return state.svgBlush;
    }
    // Run only in this diagnostic, after normal screenshots: render the real
    // framebuffer twice synchronously, masking only the dedicated blush draw
    // on the second pass. The face, eyes, pose and framebuffer stay identical.
    const data = await page.evaluate(() => {
      const m = window.__mera;
      const gpu = m.gpuRenderer;
      const render = gpu.render;
      let gl = document.getElementById('gpuStage').getContext('webgl2');
      // Exclude this one QA-only lookup from the counter used for interaction.
      window.qaPawCanvas.getContext--;
      let diagnostic;
      gpu.render = function (args) {
        const blush = args.expression?.(args.items.find(it => it.id === 'face-pout'), args);
        const frame = blush?.frames?.[0];
        const draw = render.call(this, args);
        if (!frame || !(frame.alpha > 0) || !blush.affine) {
          diagnostic = { alpha: 0, pixelDifference: 0 };
          return draw;
        }
        const [a, b, c, d, tx, ty] = blush.affine;
        const read = () => [207, 521].flatMap(cx => {
          const rgba = new Uint8Array(4);
          const cy = 550;
          const x = Math.round((a * cx + c * cy + tx) * args.cam.s + args.cam.tx);
          const y = gl.drawingBufferHeight - 1 - Math.round((b * cx + d * cy + ty) * args.cam.s + args.cam.ty);
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
          return [...rgba];
        });
        const withBlush = read();
        const removed = { ...args, expression: (item, values) => item.id === 'face-pout' ? { frames: [] } : args.expression(item, values) };
        render.call(this, removed);
        const withoutBlush = read();
        render.call(this, args);
        diagnostic = { alpha: blush.frames.reduce((sum, f) => sum + f.alpha, 0), withBlush, withoutBlush,
          pixelDifference: Math.max(...withBlush.map((x, i) => Math.abs(x - withoutBlush[i]))), glError: gl.getError() };
        return draw;
      };
      try { m.render(); } finally { gpu.render = render; }
      return diagnostic;
    });
    assert(data, '没有实际 GPU 绘制');
    if (active) assert(data.alpha > 0.08 && data.pixelDifference >= 3 && data.glError === 0,
      `独立 GPU 小腮红未影响 framebuffer：${JSON.stringify(data)}`);
    else assert(data.alpha < 0.025 && data.pixelDifference <= 2, 'GPU 残留腮红');
    return data;
  }
  async function fixedRelease(side) {
    // This is a second trusted gesture. Keep the crop pose reproducible even
    // when real SwiftShader rAF skips the first spring lobe. Advance the actual
    // simulation, unchanged, after a real release and retain each mesh sample.
    await begin(side);
    await move(0, 87);
    await page.waitForFunction(() => window.__mera.paw.tipSigned > 35, null, { timeout: 6500 });
    await page.evaluate(() => { window.__mera.state.frozen = true; });
    try {
      await send('touchEnd');
      const samples = [];
      for (const [name, count] of [['stretch', 1], ['overshoot', 8], ['return', 9], ['settled', 162]]) {
        samples.push(...await page.evaluate(count => {
          const m = window.__mera;
          if (m.pointer.active || m.paw.active || m.paw.capturedSide !== null) throw Error('真实 release 未释放指针/侧别');
          return Array.from({ length: count }, () => {
            m.state.t += 1 / 60;
            m.simulate(1 / 60);
            return window.qaPaw.state();
          });
        }, count));
        await page.evaluate(() => window.__mera.render());
        await screenshot(`release-${side}-${name}`);
      }
      assert(samples.every(f => f.limbs.finite && !f.limbs.inverted), '固定步释放中实际网格非有限或翻转');
      return samples;
    } finally {
      await page.evaluate(() => { window.__mera.state.frozen = false; });
    }
  }

  try {
    const booted = await record(`${expected}-boot`, async () => {
      await page.addInitScript(initInstrumentation);
      await page.goto(address.href, { waitUntil: 'load', timeout: 45000 });
      const value = await waitBoot(page, expected);
      assert.deepEqual(errors, []);
      assert.deepEqual(network, []);
      return value;
    });
    if (!booted) return;
    touch = await context.newCDPSession(page);
    await startRecorder(page);
    const canvasCalls = () => page.evaluate(() => window.qaPawCanvas);
    const initialCanvas = await canvasCalls();
    const petResults = {};
    for (const side of ['left', 'right']) {
      await scenario(`pet-${side}`, async () => {
        await waitIdle();
        if (side === 'left') {
          await screenshot('idle');
          await checkBlush(await current(), false);
        }
        await begin(side);
        await checkDown('limbs', side);
        await rub(10, 12, 34);
        const lockPose = () => page.evaluate(() => {
          const m = window.__mera;
          if (m.paw.expression.pawClosure < 0.18 || m.paw.expression.pawShyMarks < 0.15) return false;
          m.state.frozen = true;
          m.render();
          return true;
        });
        try {
          let locked = await lockPose();
          for (let i = 0; i < 8 && !locked; i++) {
            await move(i % 2 ? -8 : 8, 0);
            locked = await lockPose();
          }
          assert(locked, '真实持续轻抚未形成全闭眼表情');
          const state = await current();
          assert(state.paw.enjoy > 0.12 && state.paw.shy > 0.06 && state.paw.anger < nearZero,
            `轻抚未得到享受/害羞：${JSON.stringify(state.paw)}`);
          assert(state.paw.expression.pawClosure >= 0.18 && state.paw.expression.pawShyMarks >= 0.15 && state.paw.expression.poutFace < 0.05 && state.mood.poutFace < 0.05,
            `轻抚未闭眼/错误混入微恼：${JSON.stringify(state.paw.expression)}`);
          petResults[side] = state.paw.expression;
          await screenshot(`pet-${side}`);
          assert.deepEqual((await current()).paw.expression, state.paw.expression, '异步截图期间表情漂移');
          const atlas = expected === 'gpu' ? await captureGpuEyes(side) : null;
          const blush = await checkBlush(state, true);
          await send('touchEnd');
          await page.evaluate(() => { window.__mera.state.frozen = false; });
          await waitIdle();
          const rest = await current();
          await checkBlush(rest, false);
          return { holding: state, rest, blush, atlas };
        } finally {
          await page.evaluate(() => { window.__mera.state.frozen = false; });
        }
      });
    }
    await scenario('short-fast-zoom-lowraf', async () => {
      await waitIdle();
      const setZoom = value => page.locator('#viewZoom').evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      const old = await page.evaluate(() => window.__mera.cam.s);
      try {
        await setZoom('1.15');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await begin('left');
        await checkDown('limbs', 'left');
        await page.evaluate(() => { window.qaPawMinRafMs = 42; });
        const scale = await page.evaluate(() => window.__mera.cam.s);
        assert(scale / old > 1.1, '未实际改变镜头缩放');
        // Stationary CSS input after camera reproject, then fast small friction.
        await delay(240);
        // Clear Chromium's mobile touch slop but stay well below the 30 CSS px pull radius.
        await rub(18, 4, 24);
        await send('touchEnd');
        const data = await page.evaluate(() => ({ frames: window.qaPaw.frames, events: window.qaPaw.events }));
        const held = data.frames.filter(f => f.active);
        assert(held.length >= 5 && peak(held, readMeter('anger')) < nearZero, '缩放/限帧使短程快摩擦误判猛拽');
        const events = data.events.filter(e => e.type === 'pointermove' && e.processed);
        const route = events.reduce((length, e, i) => length + (i ? Math.hypot(e.x - events[i - 1].x, e.y - events[i - 1].y) : 0), 0);
        const radial = Math.max(...events.map(e => Math.hypot(e.x - start[0], e.y - start[1])));
        assert(events.length >= 8 && route >= 85 && radial <= 20, `摩擦输入不充分：moves ${events.length}, path ${route}, radius ${radial}`);
        const rafMeanMs = (held.at(-1).raf - held[0].raf) / (held.length - 1);
        assert(rafMeanMs >= 39, `预期的低帧节奏未施加：${rafMeanMs}`);
        return { zoomRatio: scale / old, route, radial, rafMeanMs };
      } finally {
        await setZoom('1');
        await page.evaluate(() => { window.qaPawMinRafMs = 0; });
      }
    });
    for (const side of ['left', 'right']) await scenario(`pull-${side}`, async () => {
      await waitIdle();
      await page.waitForFunction(() => window.__mera.paw.phase === 'idle', null, { timeout: 10000 });
      const baseline = await current();
      await begin(side);
      await checkDown('limbs', side);
      if (side === 'left') {
        await move(0, 24);
        await delay(280);
        assert((await current()).paw.anger < nearZero, '未过距离阈值先怒');
      }
      await move(0, 87);
      await page.waitForFunction(() => window.__mera.paw.anger > 0.18, null, { timeout: 4000 });
      await delay(360);
      const holding = await current();
      const outside = await page.evaluate(() => window.qaPaw.events.find(e => e.type === 'pointermove' && e.part !== 'limbs'));
      assert(outside?.trusted && outside.processed && outside.captured && outside.side === side && holding.paw.side === side && holding.paw.active,
        `拖出脚后未捕获原侧：${JSON.stringify(outside)}`);
      const face = holding.paw.expression;
      assert(face?.pawAnger > 0.65 && face.poutFace > 0.65 && face.pawClosure < 0.09 &&
        face.pawBlush >= (petResults[side]?.pawBlush ?? 0.4) + 0.12 && face.pawShyMarks < 0.05 && holding.mood.poutFace < 0.08,
      `猛拽表情未红怒或污染尾巴 mood：${JSON.stringify(face)}`);
      await screenshot(`pull-${side}`);
      const blush = await checkBlush(holding, true);
      await send('touchEnd');
      await waitIdle();
      const trace = await page.evaluate(() => [...window.qaPaw.frames]);
      const opposite = side === 'left' ? 'right' : 'left';
      const dy = (frame, foot, part) => frame.limbs[foot][part][1] - baseline.limbs[foot][part][1];
      const relative = frame => dy(frame, side, 'tip') - dy(frame, side, 'root');
      const stretch = relative(holding);
      assert(stretch > 10 && Math.abs(dy(holding, side, 'root')) < stretch * 0.33 &&
        Math.abs(dy(holding, opposite, 'tip')) < stretch * 0.27, '真正的 limbs 网格未体现同侧拉伸/稳定根部和独立双脚');
      const realtime = trace.filter(f => f.paw.phase === 'rebound').map(f => ({ raf: f.raf, t: f.t, mesh: relative(f), offset: f.diagnostics.tipSigned }));
      assert(realtime.length >= 4 && realtime.some(f => f.mesh < -0.45) && realtime.some(f => f.mesh > 0.45),
        `实时释放未观测到网格两侧：${JSON.stringify(realtime.slice(0, 12))}`);
      const rest = await current();
      await checkBlush(rest, false);
      await page.waitForFunction(() => window.__mera.paw.phase === 'idle', null, { timeout: 10000 });
      const fixed = await fixedRelease(side);
      const visibleMesh = rebound(fixed.map(f => ({ t: f.t, offset: relative(f) })), { snap: 0.5, swing: 0.45, settled: 3 });
      const overlay = rebound(fixed.map(f => ({ t: f.t, offset: f.diagnostics.tipSigned })));
      return { holding, rest, outside, blush, realtime, firstLobeSeenInRaf: realtime[0].mesh > 0.5,
        fixedDtSeconds: 1 / 60, fixedSamples: fixed.map(f => ({ t: f.t, offset: f.diagnostics.tipSigned, mesh: relative(f) })),
        meshRebound: visibleMesh, overlayRebound: overlay };
    });
    await scenario('cancel', async () => {
      await waitIdle();
      await begin('right');
      await checkDown('limbs', 'right');
      await move(0, 87);
      await page.waitForFunction(() => window.__mera.paw.anger > 0.15, null, { timeout: 4000 });
      await send('touchCancel');
      await waitIdle();
      const events = await page.evaluate(() => window.qaPaw.events);
      assert(events.some(e => e.type === 'pointercancel' && !e.processed && !e.captured) && !events.some(e => e.type === 'pointerup'),
        '未走可信 pointercancel 清理路径');
      return current();
    });
    if (expected === 'svg') {
      for (const method of ['hide', 'rebuild', 'reset', 'blur']) await scenario(`clear-${method}`, async () => {
        await waitIdle();
        await begin('left');
        await checkDown('limbs', 'left');
        await move(0, 87);
        await page.waitForFunction(() => window.__mera.paw.anger > 0.15, null, { timeout: 4000 });
        const change = await page.evaluate(method => {
          const m = window.__mera;
          const scene = m.scene;
          const limbs = () => m.scene.items.find(it => it.id === 'limbs');
          if (method === 'hide') document.querySelector('label[title="limbs"] input').click();
          if (method === 'rebuild') {
            const quality = document.querySelector('#quality');
            quality.value = quality.value === '1' ? '1.8' : '1';
            quality.dispatchEvent(new Event('change', { bubbles: true }));
          }
          if (method === 'reset') document.querySelector('#btnReset').click();
          if (method === 'blur') window.dispatchEvent(new Event('blur')); // Simulated lifecycle notification, not a trusted touch.
          return { sceneReplaced: scene !== m.scene, visible: limbs().visible, vertices: limbs().mesh.parts.length };
        }, method);
        assert.equal(change.sceneReplaced, method === 'rebuild');
        assert.equal(change.visible, method !== 'hide');
        try {
          await waitIdle(); // Verify cleanup BEFORE sending the remaining touch events.
          await move(0, 70);
          await delay(160);
          const clean = await current();
          assert(!clean.paw.active && clean.paw.anger < nearZero, '该清理路径被同一根仍按着的手指重新激活');
          await send('touchEnd');
          return { change, clean };
        } finally {
          if (method === 'hide') await page.locator('label[title="limbs"] input').evaluate(el => { if (!el.checked) el.click(); });
        }
      });
    }
    await record(`${expected}-canvas-stable`, async () => {
      const after = await canvasCalls();
      assert.deepEqual(after, initialCanvas, '交互期间创建了 Canvas 或重新获取了绘图上下文');
      return { before: initialCanvas, after };
    });
    if (expected === 'gpu') await scenario('restore', async result => {
      const evidence = result.restoreEvidence = {};
      await waitIdle();
      await begin('left');
      await checkDown('limbs', 'left');
      await move(0, 87);
      await page.waitForFunction(() => window.__mera.paw.tipSigned > 12, null, { timeout: 5000 });
      const pulling = evidence.pulling = await current();
      const before = evidence.before = await page.evaluate(() => {
        const m = window.__mera;
        const canvas = document.getElementById('gpuStage');
        const gl = canvas.getContext('webgl2');
        const ext = gl.getExtension('WEBGL_lose_context');
        if (!ext) throw Error('缺少 WEBGL_lose_context');
        const events = [];
        for (const type of ['webglcontextlost', 'webglcontextrestored']) canvas.addEventListener(type, e => events.push({ type, trusted: e.isTrusted, prevented: e.defaultPrevented }));
        window.qaPawRestore = { canvas, ext, events, scene: m.scene, mesh: m.scene.items.find(it => it.id === 'limbs').mesh };
        return { gen: m.assetLoadState.generationCount, restore: m.gpuRenderer.diagnostics.restoreCount };
      });
      await page.evaluate(() => window.qaPawRestore.ext.loseContext());
      await page.waitForFunction(() => window.qaPawRestore.events.some(e => e.type === 'webglcontextlost') && window.__mera.activeRenderer === 'svg', null, { timeout: 10000 });
      const lost = evidence.lost = await current();
      assert(lost.paw.active && lost.paw.capturedSide === 'left' && lost.diagnostics.tipSigned > 10, '丢失后 SVG 未保留正在进行的抓脚');
      // Wait for processing, not merely CDP ACK, and compare only the settled
      // pose. Drift after a transient threshold crossing is not a restore bug.
      await move(0, 30);
      await page.waitForFunction(() => {
        const {pointer, paw} = window.__mera;
        return pointer.active && paw.capturedSide === 'left' && Math.abs(paw.distanceCss - 30) < 0.5;
      }, null, {timeout: 3000});
      evidence.retreatProcessed = await current();
      const settled = await page.waitForFunction(({after, initialTip}) => {
        const frames = window.qaPaw.frames;
        const last = frames.at(-1);
        if (!last || last.now <= after) return false;
        let firstIndex = frames.length - 1;
        while (firstIndex > 0 && (frames.length - firstIndex < 6 || last.raf - frames[firstIndex].raf < 150)) firstIndex--;
        const run = frames.slice(firstIndex);
        if (run.length < 6 || last.raf - run[0].raf < 150 || run[0].now <= after) return false;
        if (!run.every((f, i) => f.backend === 'svg' && f.active && f.paw.active && f.paw.capturedSide === 'left' &&
          Math.abs(f.diagnostics.distanceCss - 30) < 0.5 && f.limbs.finite && (i === 0 || f.raf > run[i - 1].raf))) return false;
        const tips = run.map(f => f.limbs.left.tip[1]);
        const range = Math.max(...tips) - Math.min(...tips);
        if (range > 2 || last.diagnostics.tipSigned <= 10 || last.diagnostics.tipSigned >= initialTip - 5) return false;
        return {frames: run.map((f, i) => ({raf: f.raf, tipY: tips[i]})), range};
      }, {after: evidence.retreatProcessed.now, initialTip: lost.diagnostics.tipSigned}, {timeout: 5000});
      evidence.fallbackStability = await settled.jsonValue();
      await settled.dispose();
      const fallback = evidence.fallback = await current();
      await screenshot('context-lost-fallback-pull');
      await page.evaluate(() => window.qaPawRestore.ext.restoreContext());
      await page.waitForFunction(() => window.__mera.activeRenderer === 'gpu' && window.qaPawRestore.events.some(e => e.type === 'webglcontextrestored'), null, { timeout: 15000 });
      const after = evidence.after = await page.evaluate(() => {
        const m = window.__mera;
        const qa = window.qaPawRestore;
        return { gen: m.assetLoadState.generationCount, restore: m.gpuRenderer.diagnostics.restoreCount,
          sameCanvas: qa.canvas === document.getElementById('gpuStage'), sameScene: qa.scene === m.scene,
          sameMesh: qa.mesh === m.scene.items.find(it => it.id === 'limbs').mesh, events: qa.events };
      });
      assert.equal(after.gen, before.gen, '恢复重新生成了纹理');
      assert.equal(after.restore, before.restore + 1);
      assert(after.sameCanvas && after.sameScene && after.sameMesh && after.events.every(e => e.trusted) && after.events[0].prevented);
      const restored = evidence.restored = await current();
      evidence.poseDeltaWorld = Math.abs(restored.limbs.left.tip[1] - fallback.limbs.left.tip[1]);
      assert(restored.backend === 'gpu' && restored.paw.active && restored.paw.capturedSide === 'left' &&
        Math.abs(restored.diagnostics.distanceCss - 30) < 0.5 && restored.diagnostics.tipSigned > 10 &&
        evidence.poseDeltaWorld <= 2, `恢复后脚姿态不连续：Δ${evidence.poseDeltaWorld.toFixed(3)} world`);
      await screenshot('context-restored-pull');
      const blush = await checkBlush(restored, true);
      await send('touchEnd');
      await waitIdle();
      return { before, after, pulling, lost, fallback, restored, blush };
    });
    for (const part of ['head', 'tail']) await scenario(`regression-${part}`, async () => {
      await waitIdle();
      await begin(part);
      const e = await page.evaluate(() => window.qaPaw.events.find(e => e.type === 'pointerdown'));
      assert(e?.trusted && e.processed && e.captured && (part === 'tail' ? e.part === 'tail' : ['face', 'eyes-open', 'eyes-closed', 'hair-locks', 'hair-wings', 'body'].includes(e.part)),
        `头尾触点未命中：${JSON.stringify(e)}`);
      await page.waitForFunction(part => {
        const m = window.__mera;
        return part === 'tail' ? m.tailDodge.amount > 0.08 : m.pointer.zone === 'head' && m.pointer.press > 0.4 && (m.mood.earL > 0.1 || m.mood.earR > 0.1);
      }, part, { timeout: 5000 });
      if (part === 'tail') await send('touchMove', await byWorld([746, 568]));
      else await send('touchMove', await byWorld([410, 358]));
      const holding = await current();
      assert(!holding.paw.active && meters.every(k => holding.paw[k] < nearZero), '头尾错误驱动脚状态');
      await send('touchEnd');
      await waitIdle();
      if (part === 'tail') await page.waitForFunction(() => window.__mera.tailDodge.amount < 0.04, null, { timeout: 12000 });
      return { hit: e, holding, rest: await current() };
    });
  } finally {
    try { if (touch) await touch.detach(); } finally { await context.close(); }
  }
}

async function tuningCases(browser, mode, bundle, output, record) {
  const baseline = mode === 'tuning-baseline';
  const renderer = mode === 'tuning-gpu' ? 'gpu' : 'svg';
  const context = await browser.newContext({ viewport: dimensions, deviceScaleFactor: 2, hasTouch: true, isMobile: true, offline: true });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(function tick(now) {
      if (window.qaTuning?.pauseCallbacks) raf(tick);
      else callback(now);
    });
  });
  const network = [], errors = [];
  page.on('request', req => { if (/^https?:/i.test(req.url())) network.push(req.url()); });
  page.on('pageerror', error => errors.push(error.message));
  let session;
  try {
    const booted = await record(`${mode}-boot`, async () => {
      const address = pathToFileURL(bundle);
      address.search = new URLSearchParams({ debug: '1', renderer, set: 'breathAmp:0' });
      await page.goto(address.href, { waitUntil: 'load', timeout: 45000 });
      const data = await waitBoot(page, renderer);
      assert.deepEqual(network, [], '离线启动仍请求 HTTP');
      assert.deepEqual(errors, [], '离线启动报错');
      return data;
    });
    if (!booted) return;
    session = await context.newCDPSession(page);
    await page.evaluate(({ points, inputEvents }) => {
      const m = window.__mera, wrap = document.querySelector('.wrap');
      const q = window.qaTuning = { events: [], frames: [], side: 'left' };
      const mesh = () => m.scene.items.find(it => it.id === 'limbs').mesh;
      function toe(side, dx = 0, dy = 0) {
        const [cx, cy] = points[side], x = cx + dx, y = cy + dy, g = mesh();
        // Bilinear warp of one fixed authored toe, independently verified by
        // the product's highest visible pixel hit and semantic paw hit.
        const u = Math.max(0, Math.min(g.cols, (x - g.bx) / g.dx));
        const v = Math.max(0, Math.min(g.rows, (y - g.by) / g.dy));
        const j = Math.min(g.cols - 1, Math.floor(u)), k = Math.min(g.rows - 1, Math.floor(v));
        const a = u - j, b = v - k, i = k * (g.cols + 1) + j;
        const p = [g.parts[i], g.parts[i + 1], g.parts[i + g.cols + 1], g.parts[i + g.cols + 2]];
        return ['x', 'y'].map(axis => p[0][axis] * (1-a) * (1-b) + p[1][axis] * a * (1-b) + p[2][axis] * (1-a) * b + p[3][axis] * a * b);
      }
      function convert([x, y], toCss = false) {
        const r = wrap.getBoundingClientRect(), c = m.cam;
        return toCss ? [r.left + (c.tx + x*c.s)*r.width/c.cw, r.top + (c.ty + y*c.s)*r.height/c.ch]
          : [((x-r.left)*c.cw/r.width-c.tx)/c.s, ((y-r.top)*c.ch/r.height-c.ty)/c.s];
      }
      function place(side) {
        const p = toe(side);
        const candidates = [[0,0], [0,-6], [0,6], [-6,0], [6,0], [0,-12], [0,12]];
        for (const [dx, dy] of candidates) {
          const w = [p[0] + dx, p[1] + dy];
          if (m.pawSideAt(...w) === side && m.hitTestAt(...w)?.id === 'limbs') return { world: w, css: convert(w, true) };
        }
        return { world: p, css: convert(p, true), notHittable: true };
      }
      q.state = () => ({ now: performance.now(), t: m.state.t, paw: m.paw, pointer: { active: m.pointer.active, id: m.pointer.id },
        toe: toe(q.side), place: place(q.side), renderer: m.activeRenderer, moodPout: m.mood.poutFace });
      q.clear = side => { q.side = side; q.events = []; q.frames = []; q.record = true; };
      function input(e, before) {
        if (!q.record || e.pointerType !== 'touch') return;
        const css = [e.clientX, e.clientY], w = convert(css), target = e.target;
        q.events.push({ type: e.type, before, isTrusted: e.isTrusted, id: e.pointerId, button: e.button,
          css, world: w, target: [target.localName, target.id, target.closest?.('[data-part]')?.dataset.part ?? null],
          timeStamp: e.timeStamp, part: m.hitTestAt(...w)?.id ?? null, hitSide: m.pawSideAt(...w), captured: wrap.hasPointerCapture(e.pointerId),
          previousFrame: q.frames.at(-2) ?? null, latestFrame: q.frames.at(-1) ?? null, state: q.state() });
      }
      for (const type of [...inputEvents, 'gotpointercapture']) {
        window.addEventListener(type, e => input(e, true), true);
        window.addEventListener(type, e => input(e, false));
      }
      requestAnimationFrame(function tick(now) {
        if (q.record) q.frames.push({ raf: now, ...q.state() });
        requestAnimationFrame(tick);
      });
      q.selectFixed = (phase, expiry) => {
        const step = () => {
          m.state.t += 1/60;
          m.simulate(1/60);
          m.render();
          const drawTime = performance.now();
          if (m.activeRenderer === 'gpu') m.gpuRenderer.finish();
          const frame = { raf: drawTime, ...q.state() };
          q.frames.push(frame);
          return frame;
        };
        let sawNegative = false;
        const hit = w => m.pawSideAt(...w) === q.side && m.hitTestAt(...w)?.id === 'limbs';
        for (let i=0; i<34; i++) {
          const frame = step(), tip = frame.paw.stretchY;
          if (tip < -3) sawNegative = true;
          if (phase === 'initial' ? tip <= 8 || sawNegative : phase === 'negative' ? tip >= -6 : !sawNegative || tip <= 6) continue;
          if (!expiry && !frame.place.notHittable) return { last: frame, chosen: frame };
          const prior = [];
          for (let y=-20; y<=29; y+=3) for (let x=-45; x<=45; x+=5) {
            const w = toe(q.side, x, y);
            if (hit(w)) prior.push(w);
          }
          const last = step();
          const w = prior.find(w => !m.hitTestAt(...w) && !m.pawSideAt(...w) &&
            [0,1,2,3,4,5,6,7].every(i => {
              const a=i*Math.PI/4, s=m.cam.dpr/m.cam.s;
              return !m.pawSideAt(w[0]+Math.cos(a)*6*s,w[1]+Math.sin(a)*6*s) && !m.pawSideAt(w[0]+Math.cos(a)*3*s,w[1]+Math.sin(a)*3*s);
            }));
          if (w) return { last, prev: frame, chosen: { ...frame, place: { world: w, css: convert(w,true) } } };
        }
        throw Error(`未形成可验证的 ${phase}/${expiry} 回弹点`);
      };
    }, { points, inputEvents });
    let down = false;
    const send = async (type, xy) => {
      if (xy) assert(xy.every((v, i) => Number.isFinite(v) && v > 0 && v < (i ? dimensions.height : dimensions.width)), `触点超出视口 ${xy}`);
      await session.send('Input.dispatchTouchEvent', { type, touchPoints: xy ? [{ x: xy[0], y: xy[1], id: 1 }] : [] });
      down = type === 'touchStart' || type === 'touchMove';
    };
    const state = () => page.evaluate(() => window.qaTuning.state());
    const waitIdle = () => page.waitForFunction(() => window.__mera.paw.phase === 'idle' && window.__mera.pointer.id === null, null, { timeout: 12000 });
    const filter = process.env.MERA_QA_PAW_CASES ? new RegExp(process.env.MERA_QA_PAW_CASES) : null;
    async function trial(name, side, task) {
      if (filter && !filter.test(`${mode}-${name}`)) return;
      await record(`${mode}-${name}`, async row => {
        await waitIdle();
        await page.evaluate(side => window.qaTuning.clear(side), side);
        try { row.data = await task(); }
        finally {
          if (down) await send('touchCancel');
          row.trace = await page.evaluate(() => { const q = window.qaTuning; q.record = q.pauseCallbacks = false; return { events: q.events, frames: q.frames }; });
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(network, []);
        return row.data;
      });
    }
    const offset = ([x, y], dx, dy) => [x + dx, y + dy];
    const grab = async side => {
      const p = (await state()).place;
      assert(!p.notHittable, `原位趾点不可命中：${side}`);
      await send('touchStart', p.css);
      assert.equal((await state()).paw.capturedSide, side);
      return p.css;
    };
    for (const distance of [0, 20, 30, 40, 50, 87]) await trial(`distance-${distance}`, 'left', async () => {
      const start = await grab('left');
      if (distance) await send('touchMove', offset(start, 0, distance));
      await delay(distance === 50 ? 1000 : 440);
      const takeShot = [0, 30, 87].includes(distance);
      const held = takeShot ? await page.evaluate(() => {
        const m = window.__mera;
        m.state.frozen = true;
        m.render();
        return window.qaTuning.state();
      }) : await state();
      if (takeShot) {
        try { await page.screenshot({ path: path.join(output, `${mode}-distance-${distance}.png`), timeout: 15000 }); }
        finally { await page.evaluate(() => { window.__mera.state.frozen = false; }); }
      }
      const movement = [held.paw.distanceCss, held.paw.distanceWorld];
      assert(Math.abs(held.paw.distanceCss - distance) <= 2, `可信拖动样本不足 ${movement}`);
      if (!baseline) {
        if (distance) assert(held.paw.tipSigned > 7, '未生气时也应有可见软拉伸');
        else assert(Math.abs(held.paw.tipSigned) < 5, '原位停按不应被当成拉扯');
        assert(distance >= 80 ? held.paw.anger > 0.2 : held.paw.anger < 0.025, `拉 ${distance} CSS px 怒值 ${held.paw.anger}`);
      }
      await send('touchEnd');
      return { held, movement };
    });
    if (!baseline) {
      await trial('stationary-30', 'left', async () => {
        const pt = await grab('left');
        await send('touchMove', offset(pt, 0, 30));
        await page.waitForFunction(() => {
          const {pointer, paw} = window.__mera;
          return pointer.active && pointer.id !== null && paw.capturedSide === 'left' && Math.abs(paw.distanceCss - 30) < 0.5;
        }, null, {timeout: 3000});
        const processed = await state();
        // Allow the initial spring response to settle, then observe continuous
        // real rAF with no artificial stepping and no further touch movement.
        const observed = await page.waitForFunction(after => {
          const frames = window.qaTuning.frames.filter(f => f.raf >= after + 600);
          return frames.length >= 4 && frames.at(-1).raf - frames[0].raf >= 500 ? frames : false;
        }, processed.now, {timeout: 5000});
        const observations = await observed.jsonValue();
        await observed.dispose();
        const tipY = observations.map(f => f.toe[1]);
        const range = Math.max(...tipY) - Math.min(...tipY);
        const events = await page.evaluate(() => window.qaTuning.events.filter(e => !e.before &&
          (e.type === 'pointerdown' || e.type === 'pointermove')));
        assert(events.length === 2 && events.every(e => e.isTrusted && e.captured && e.id === processed.pointer.id),
          '静持测试没有同一根可信且已捕获的指针');
        assert(observations.every((f, i) => f.renderer === renderer && f.pointer.active && f.pointer.id === processed.pointer.id &&
          f.paw.capturedSide === 'left' && Math.abs(f.paw.distanceCss - 30) < 0.5 && Number.isFinite(f.toe[1]) &&
          (i === 0 || f.raf > observations[i - 1].raf)), '静持窗口发生失捕获、触点变化或非有限形变');
        assert(observations.at(-1).paw.tipSigned > 7 && range < 1,
          `静持 30 CSS px 时脚尖仍振荡：实际网格半秒极差 ${range.toFixed(3)} world`);
        await send('touchEnd');
        return { processed, frames: observations.length, windowMs: observations.at(-1).raf - observations[0].raf, range, tipY };
      });
      await trial('brief-large-then-retreat', 'right', async () => {
        const pt = await grab('right');
        await page.evaluate(() => { window.qaTuning.pauseCallbacks = true; });
        await send('touchMove', offset(pt, 0, 87));
        const step = count => page.evaluate(count => {
          const m = window.__mera;
          for (let i = 0; i < count; i++) { m.state.t += 1/60; m.simulate(1/60); }
          m.render();
          return window.qaTuning.state();
        }, count);
        const immediate = await state();
        assert(immediate.paw.distanceCss >= 85 && immediate.paw.anger < 0.025, '快速越界瞬间发怒');
        const beforeRetreat = await step(7);
        assert(beforeRetreat.paw.anger < 0.025 && beforeRetreat.paw.stretchY > 10, '短促大拉须先软拉伸而不怒');
        await send('touchMove', offset(pt, 0, 50));
        await page.waitForFunction(() => window.__mera.paw.distanceCss >= 48 && window.__mera.paw.distanceCss <= 52, null, { polling: 10, timeout: 3000 });
        const afterRetreat = await step(32);
        assert(afterRetreat.paw.anger < 0.025 && afterRetreat.paw.stretchY > 10, '退回阈值内后错误累计怒意');
        await send('touchEnd');
        return { immediate, beforeRetreat, afterRetreat };
      });
    }
    await trial('shy-pet', 'left', async () => {
      const pt = await grab('left');
      for (let i = 0; i < 28; i++) {
        await send('touchMove', offset(pt, 9 * Math.sin(i * Math.PI / 6), 0));
        await delay(34);
      }
      const held = await page.evaluate(() => {
        const m = window.__mera;
        m.state.frozen = true;
        m.render();
        const node = document.querySelector('[data-expr-runtime="paw-blush"]');
        return { ...window.qaTuning.state(), svgOpacity: node ? Number(node.getAttribute('opacity')) : null,
          svgWarmMarks: !!node?.querySelector('[data-paw-blush-style="warm"]') };
      });
      try {
        if (!baseline) {
          const exp = held.paw.expression;
          assert(exp.pawBlush > 0.46 && exp.pawShyMarks > 0.15 && exp.pawClosure > 0.18 && exp.poutFace < 0.05 && held.paw.anger < 0.025,
            `真实轻抚缺少可读羞态：${JSON.stringify(exp)}`);
          if (renderer === 'svg') assert(Math.abs(held.svgOpacity - exp.pawBlush) < 0.01 && held.svgWarmMarks, 'SVG 未实际挂载羞红与暖线');
        }
        await page.screenshot({ path: path.join(output, `${mode}-shy-pet.png`), timeout: 15000 });
        await send('touchEnd');
        return { held };
      } finally { await page.evaluate(() => { window.__mera.state.frozen = false; }); }
    });
    const trials = baseline ? [['left','initial','live'], ['right','negative','live'], ['left','positive','live'], ['right','negative','live-previous']]
      : [['left','initial','fixed'], ['right','negative','fixed'], ['left','positive','fixed'], ['right','positive','fixed'],
        ['left','initial','recent'], ['right','initial','recent'], ['right','initial','expired'],
        ...(renderer === 'svg' ? [['left','initial','live'], ['right','negative','live-previous']] : [])];
    for (const [side, phase, kind] of trials) {
      const stale = /previous|recent|expired/.test(kind);
      const fixed = !kind.startsWith('live');
      await trial(`regrab-${side}-${phase}-${kind}`, side, async () => {
        const css = await grab(side);
        await send('touchMove', offset(css, 0, 87));
        await page.waitForFunction(() => window.__mera.paw.tipSigned > 26, null, { timeout: 5000 });
        await delay(140);
        if (fixed) await page.evaluate(() => { window.qaTuning.pauseCallbacks = true; });
        await send('touchEnd');
        const selected = fixed ? await page.evaluate(({ phase, stale }) => window.qaTuning.selectFixed(phase, stale), { phase, stale }) : await page.evaluate(({ phase, stale }) => {
          const q = window.qaTuning;
          return new Promise((resolve, reject) => {
            const begin = performance.now();
            function tick() {
              const all = q.frames.filter(f => f.paw.phase === 'rebound');
              const last = all.at(-1);
              if (last) {
                const n = last.paw.tipSigned;
                const negative = all.findIndex(f => f.paw.tipSigned < -3);
                const match = phase === 'initial' ? n > 5 && negative < 0 : phase === 'negative' ? n < -3 : negative >= 0 && n > 3;
                const prev = all.at(-2) ?? q.frames.at(-2);
                if (match && !(stale ? prev : last)?.place.notHittable) return resolve({ last, prev, chosen: stale ? prev : last });
              }
              if (performance.now() - begin > 1300) return reject(Error(`释放相位未采到: ${phase}; ${all.slice(0,8).map(f=>f.paw.tipSigned)}`));
              requestAnimationFrame(tick);
            }
            tick();
          });
        }, { phase, stale });
        assert(selected.chosen?.place, '没有可见趾定位证据');
        const pt = selected.chosen.place.css;
        if (kind === 'expired') await delay(125);
        await send('touchStart', pt);
        const direction = fixed && selected.last.paw.stretchY > 0 ? -1 : 1;
        await send('touchMove', offset(pt, 0, 27 * direction));
        await page.waitForFunction(() => {
          const events = window.qaTuning.events;
          const starts = events.filter(e => e.type === 'pointerdown' && !e.before);
          return starts.length >= 2 && events.some(e => !e.before && e.type === 'pointermove' &&
            e.id === starts.at(-1).id && e.timeStamp >= starts.at(-1).timeStamp);
        }, null, { polling: 10, timeout: 3000 });
        const immediate = await state();
        if (fixed) {
          await page.evaluate(() => {
            const m = window.__mera;
            for (let i = 0; i < 6; i++) { m.state.t += 1/60; m.simulate(1/60); }
            m.render();
          });
        } else await delay(170);
        const dragged = await state();
        await send('touchEnd');
        const touches = await page.evaluate(() => window.qaTuning.events.filter(e => e.type === 'pointerdown'));
        const pre = touches.filter(e => e.before).at(-1), post = touches.filter(e => !e.before).at(-1);
        const hit = post?.state.paw.capturedSide === side && post.captured && post.state.pointer.id === post.id;
        const result = { selected, stale, pre, post, hit, immediate, dragged,
          releaseToDownMs: await page.evaluate(() => {
            const events = window.qaTuning.events.filter(e => e.before);
            return events.filter(e => e.type === 'pointerdown').at(-1)?.timeStamp - events.find(e => e.type === 'pointerup')?.timeStamp;
          }) };
        // Only baseline mode treats misses as observations; each eligible
        // candidate hit, and the expired-frame miss, are hard assertions.
        assert(pre?.isTrusted && post?.isTrusted && pre.state.paw.phase === 'rebound', '不是回弹中的新可信 pointerdown');
        if (!baseline) {
          const age = pre.state.now - selected.chosen.raf;
          if (kind === 'recent' && renderer === 'gpu' && age > 100) {
            assert(!pre.hitSide && !pre.part && !hit && !post.state.paw.startSource, '实际过期的旧 GPU 轮廓不应捕获');
            return { ...result, coverage: 'software-gl-handler-outside-100ms', processingAgeMs: age };
          }
          if (kind === 'live-previous' && pre.part && pre.part !== 'limbs') {
            assert(!pre.hitSide && !hit && !post.state.paw.startSource, '旧帧不应抢占当前其他部位');
            return { ...result, coverage: 'current-non-paw-part-takes-priority', processingAgeMs: age };
          }
          if (kind === 'expired') {
            assert(age > 100 && !pre.hitSide && !hit && !post.state.paw.startSource, '过期轮廓不应捕获爪部');
          } else {
            if (kind === 'recent') assert(age >= 0 && age <= 100 && !pre.hitSide && !pre.part && post.state.paw.startSource === 'recent-frame',
              `近期旧帧未走精确容错：age=${age}, ${post.state.paw.startSource}`);
            else if (fixed || pre.hitSide) assert(pre.hitSide === side && post.state.paw.startSource === 'current', '当前可见脚趾未优先捕获');
            else assert(age >= 0 && age <= 100 && ['recent-frame','near-current'].includes(post.state.paw.startSource),
              `实时重抓未取有效的近期脚趾：age=${age}, source=${post.state.paw.startSource}`);
            assert(hit && immediate.paw.distanceCss >= 25 && direction * (dragged.toe[1] - post.state.toe[1]) > 5,
              `重抓后首拖未沿正确方向改动网格：${JSON.stringify({ hit, direction, delta: dragged.toe[1] - post.state.toe[1] })}`);
          }
        }
        return result;
      });
    }
  } finally { try { if (session) await session.detach(); } finally { await context.close(); } }
}

async function compareSimulation(browser, bundle, baseline, record) {
  await record('sim-js-fixed-step', async () => {
    async function sample(file, candidate) {
      const context = await browser.newContext({ viewport: dimensions, deviceScaleFactor: 2, hasTouch: true, isMobile: true, offline: true });
      try {
        const page = await context.newPage();
        const url = pathToFileURL(file);
        url.search = new URLSearchParams({ debug: '1', freeze: '1', renderer: 'svg', set: 'breathAmp:0' });
        await page.goto(url.href, { waitUntil: 'load', timeout: 30000 });
        await page.waitForFunction(() => window.__mera?.scene && window.__mera.state.frozen && !document.getElementById('loading'));
        const touch = await context.newCDPSession(page);
        const pt = await page.evaluate(worldToScreen, points.left);
        const send = (type, x, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: x == null ? [] : [{ x, y, id: 1 }] });
        const measure = (label, frames = 100) => page.evaluate(({ label, frames, candidate }) => {
          const m = window.__mera;
          if (label === 'pull' && (!m.pointer.active || (candidate && m.paw.side !== 'left'))) throw Error('基准未收到可信抓脚输入');
          const samples = [];
          for (let i = 0; i < 40 + frames; i++) {
            const t = performance.now();
            m.simulate(1 / 60);
            const ms = performance.now() - t;
            if (i >= 40) samples.push(ms);
          }
          const sorted = [...samples].sort((a, b) => a - b);
          return { samples: samples.length, meanMs: samples.reduce((a, b) => a + b, 0) / frames,
            medianMs: sorted[Math.floor(frames * 0.5)], p95Ms: sorted[Math.ceil(frames * 0.95) - 1], pawAnger: m.paw?.anger ?? null };
        }, { label, frames, candidate });
        const idle = await measure('idle');
        await send('touchStart', ...pt);
        await send('touchMove', pt[0], pt[1] + 87);
        const pull = await measure('pull');
        await send('touchEnd');
        return { idle, pull, sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex') };
      } finally { await context.close(); }
    }
    const before = await sample(baseline, false);
    const after = await sample(bundle, true);
    const ratio = { idle: after.idle.meanMs / before.idle.meanMs, pull: after.pull.meanMs / before.pull.meanMs };
    assert(before.idle.meanMs > 0 && before.pull.meanMs > 0 && after.pull.pawAnger > 0.5, '基准时间/抓脚状态无效');
    return { before, after, ratio, investigate: Math.max(ratio.idle, ratio.pull) > 1.3,
      note: '60Hz 固定 dt，每段 40 步预热/100 步主线程 JS；旧版仅同位置输入，无专门脚动力。不包括 DOM、GPU、光栅或真实帧率。' };
  });
}

async function main() {
  const [outputArg, ...requested] = process.argv.slice(2);
  if (!outputArg || /^--?h(?:elp)?$/.test(outputArg)) {
    console.log('用法：node tools/check-paw-interaction.cjs <输出目录> [unit bundle svg gpu sim-js tuning-baseline tuning-svg tuning-gpu]\nunit、bundle 不启动 Chromium；默认运行 unit/bundle/svg/gpu。MERA_QA_BUNDLE 指定冻结的离线包；sim-js 另需 MERA_QA_BASELINE。tuning-baseline 只记录旧包的真实重抓，不把已知失败当作新候选通过。');
    if (!outputArg) process.exitCode = 1;
    return;
  }
  const selection = requested.length ? requested : names;
  assert(selection.every(k => allNames.includes(k)) && new Set(selection).size === selection.length, `非法/重复场景：${selection}`);
  if (selection.includes('sim-js')) assert(process.env.MERA_QA_BASELINE, 'sim-js 需 MERA_QA_BASELINE 指定前版 HTML');
  const output = path.resolve(outputArg);
  const bundle = path.resolve(process.env.MERA_QA_BUNDLE || path.join(repo, 'dist/mera-lab.html'));
  await fs.mkdir(output, { recursive: true });
  const report = { selection, bundle, results: [], environment: '浏览器场景使用无头 Chromium 移动模拟、离线，不是实体 GPU 或显示帧率测量。' };
  const record = async (name, test) => {
    const row = { name, ok: false };
    const start = performance.now();
    report.results.push(row);
    try { row.data = await test(row); row.ok = true; }
    catch (error) { row.error = error.stack; }
    row.durationMs = Math.round(performance.now() - start);
    console.log(`${row.ok ? 'PASS' : 'FAIL'} ${name}${row.ok ? '' : ` | ${row.error.split('\n')[0]}`}`);
    return row.ok;
  };
  const anyBrowser = selection.some(k => k === 'svg' || k === 'gpu' || k === 'sim-js' || k.startsWith('tuning-'));
  try {
    if (selection.includes('unit')) await runUnit(record);
    if (selection.includes('bundle') || anyBrowser) {
      const ok = await record('bundle', async () => { return report.bundleInfo = checkBundle(await fs.readFile(bundle)); });
      if (!ok && anyBrowser) throw Error('离线包预检查失败，不启动 Chromium');
    }
    if (anyBrowser) {
      const { launchChromium } = require('./check-headless-gl.cjs');
      const browser = await launchChromium();
      try {
        report.chromium = browser.version();
        for (const backend of ['svg', 'gpu']) if (selection.includes(backend)) await browserCases(browser, backend, bundle, output, record);
        if (selection.includes('sim-js')) await compareSimulation(browser, bundle, path.resolve(process.env.MERA_QA_BASELINE), record);
        for (const mode of selection.filter(k => k.startsWith('tuning-'))) await tuningCases(browser, mode, bundle, output, record);
      } finally { await browser.close(); }
    }
  } catch (error) { report.error = error.stack; }
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (report.error) console.error(report.error);
  if (report.error || report.results.some(r => !r.ok)) process.exitCode = 1;
}

if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
