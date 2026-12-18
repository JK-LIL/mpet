#!/usr/bin/env node
/**
 * 手机互动页 (?embed=pet) 冷启与持续触控基准（只读：不改包、不联网）。
 *
 * 用法：
 *   node tools/bench-pet.cjs --baseline <006f543 的 mera-lab.html> \
 *     --candidate <候选 mera-lab.html> [--out /tmp/mera-pet-bench]
 *   node tools/bench-pet.cjs --candidate dist/mera-lab.html --mode cold
 *   node tools/bench-pet.cjs --baseline a.html --candidate b.html --mode touch --scenarios head,tail,paw
 *
 * 环境：390×844 CSS px、DPR 2、移动端触摸上下文、file:// 离线单文件、bundled Chromium 无头 + SwiftShader。
 * 冷启：每次全新浏览器 + 新 context，加载 ?embed=pet&theme=light（不带 debug）。每个 bundle 先跑 1 次预热
 *       （不计入），再取 N 个样本，记录 navigationStart → mera-ready 的 performance.now() 与最长 long task。
 * 触控：?embed=pet&debug=1 以便采样实际命中的 zone；渲染路径与非 debug 相同。
 *       页面内 rAF 每帧派发一次合成 PointerEvent（pointerType=touch），先更新触点，再让应用的 rAF 回调
 *       模拟/渲染；等价于设备把高频触点合批成每帧一次。不同候选的每秒事件数随帧率变化，但每帧输入量一致。
 *   head：按住头心，x = cx + 26·sin(2πt/0.25)，y = cy + 5·sin(2πt/1.0)（CSS px；不出 head 安全区且够快）
 *   tail：围绕尾心半径 32 CSS px、周期 0.4 s 的圆周
 *   paw ：0.28 s 内向下拉 82 px，保持并小摆 0.5 s，抬起 0.26 s，周期 1.1 s
 *   idle：无触点
 * 指标：唯一 rAF 计数→FPS；相邻 rAF 间隔中位/P95/最长；>25 ms、>33.4 ms 慢帧占比；每帧 rAF 回调 JS 耗时
 *       （应用+驱动的回调总耗时 ÷ rAF 帧数）与单回调 P95；触点 zone 命中率。每轮结果与中位数写入 <out>/report.json。
 *
 * 无头 Chromium 的光栅环境与手机 WebView 不同。请只对比同机同手势下的数据。
 * 正式对照建议 5 轮交替先后顺序，取各轮中位数。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { launchChromium } = require('./check-headless-gl.cjs');

const VIEWPORT = { width: 390, height: 844 };
const DPR = 2;
const SCENARIOS = ['idle', 'head', 'tail', 'paw'];
const TOUCH_QUERY = '?embed=pet&debug=1';

function usage(exitCode = 0) {
  const text = fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 32).join('\n').replace(/^ \* ?/gm, '');
  console.log(text);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const out = {
    baseline: null, candidate: null, out: null, mode: 'all', scenarios: SCENARIOS.slice(),
    coldSamples: 7, touchRounds: 5, seconds: 6, warmup: 1.1, theme: 'light', coldWarmup: 1,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} 缺少参数`);
      return argv[++i];
    };
    switch (arg) {
      case '--baseline': out.baseline = path.resolve(value()); break;
      case '--candidate': out.candidate = path.resolve(value()); break;
      case '--out': out.out = path.resolve(value()); break;
      case '--mode': out.mode = value(); break;
      case '--scenarios': out.scenarios = value().split(',').map(s => s.trim()).filter(Boolean); break;
      case '--cold-samples': out.coldSamples = Number(value()); break;
      case '--touch-rounds': out.touchRounds = Number(value()); break;
      case '--seconds': out.seconds = Number(value()); break;
      case '--warmup': out.warmup = Number(value()); break;
      case '--theme': out.theme = value(); break;
      case '--cold-warmup': out.coldWarmup = Number(value()); break;
      case '--help': case '-h': usage(0); break;
      default: throw new Error(`未知参数 ${arg}`);
    }
  }
  if (!['all', 'cold', 'touch'].includes(out.mode)) throw new Error('--mode 只能是 all / cold / touch');
  for (const s of out.scenarios) if (!SCENARIOS.includes(s)) throw new Error(`未知场景 ${s}`);
  if (!out.baseline && !out.candidate) throw new Error('至少提供 --candidate（或只用 --baseline 做单列）');
  if (!Number.isInteger(out.coldSamples) || out.coldSamples < 1) throw new Error('--cold-samples 需为正整数');
  if (!Number.isInteger(out.touchRounds) || out.touchRounds < 1) throw new Error('--touch-rounds 需为正整数');
  if (!Number.isFinite(out.seconds) || out.seconds <= 0) throw new Error('--seconds 需为正数');
  if (!Number.isFinite(out.warmup) || out.warmup < 0) throw new Error('--warmup 需为非负数');
  return out;
}

const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : value;
const median = values => {
  const a = values.slice().sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : NaN;
};
const percentile = (values, p) => {
  const a = values.slice().sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.ceil(a.length * p) - 1)] : NaN;
};
const mean = values => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const fileHash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fileUrl = file => pathToFileURL(file).href;

async function makeContext(browser) {
  return browser.newContext({viewport: VIEWPORT, deviceScaleFactor: DPR, isMobile: true, hasTouch: true});
}

async function coldPass(bundle, {theme, measure}) {
  const browser = await launchChromium();
  try {
    const context = await makeContext(browser);
    const page = await context.newPage();
    if (!measure) {
      await page.goto(`${fileUrl(bundle)}?embed=pet&theme=${theme}`, {waitUntil: 'commit'});
      await page.waitForFunction(() => document.documentElement.dataset.meraReady === 'true', null, {timeout: 30000});
      await context.close();
      return null;
    }
    await page.addInitScript(() => {
      window.__cold = {readyAt: null, events: 0, longTasks: [], errors: []};
      window.addEventListener('mera-ready', () => {
        window.__cold.events++;
        if (window.__cold.readyAt === null) window.__cold.readyAt = performance.now();
      });
      window.addEventListener('error', event => window.__cold.errors.push(String(event.message || event.error)));
      try {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.__cold.longTasks.push({start: entry.startTime, duration: entry.duration});
        }).observe({type: 'longtask', buffered: true});
      } catch {}
    });
    await page.goto(`${fileUrl(bundle)}?embed=pet&theme=${theme}`, {waitUntil: 'commit'});
    await page.waitForFunction(() => document.documentElement.dataset.meraReady === 'true', null, {timeout: 30000});
    await page.waitForTimeout(120); // 让 load / longtask observer 落盘
    const data = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const html = document.documentElement;
      return {
        readyAt: window.__cold.readyAt,
        readyEvents: window.__cold.events,
        dclStart: nav?.domContentLoadedEventStart ?? null,
        loadEnd: nav?.loadEventEnd ?? null,
        longTasks: window.__cold.longTasks,
        errors: window.__cold.errors,
        ready: html.dataset.meraReady,
        isReady: html.classList.contains('is-ready'),
        theme: html.dataset.theme,
        title: document.title,
      };
    });
    await context.close();
    return data;
  } finally { await browser.close(); }
}

/**
 * 在页面里完成：采样安全区中心 → rAF 驱动触点 → 记录 rAF 间隔/命中率。
 * 必须自包含（会被序列化进页面执行，不引用外部变量）。
 */
async function runTouch({scenario, seconds, warmup}) {
  const m = window.__mera;
  const html = document.documentElement;
  if (!m || html.dataset.meraReady !== 'true') throw new Error('页面尚未 ready 或没有 debug 接口');
  const wrap = document.querySelector('.wrap');
  if (!wrap) throw new Error('找不到 .wrap');
  const rect = wrap.getBoundingClientRect();
  const smallMean = values => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

  function pickCenters() {
    // 在角色包围盒内按 10 世界单位网格找 zone，再选周围 8 方向同 zone 的最大安全圆点。
    const buckets = {};
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of m.scene.items) {
      const b = it.part.bounds;
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
    }
    for (let y = Math.ceil(y0) + 6; y < y1; y += 10) {
      for (let x = Math.ceil(x0) + 6; x < x1; x += 10) {
        const zone = m.findZoneAt(x, y);
        if (zone === 'none') continue;
        let key = zone;
        if (zone === 'paw') {
          const side = m.pawSideAt(x, y);
          if (!side) continue;
          key = `paw-${side}`;
        }
        (buckets[key] ||= []).push({x, y});
      }
    }
    const picked = {};
    for (const key of ['head', 'tail', 'paw-left', 'paw-right']) {
      const arr = buckets[key];
      if (!arr?.length) continue;
      const cx = smallMean(arr.map(p => p.x));
      const cy = smallMean(arr.map(p => p.y));
      const same = (x, y) => key.startsWith('paw-') ? (m.pawSideAt(x, y) === key.slice(4)) : (m.findZoneAt(x, y) === key);
      const near = arr.slice().sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy)).slice(0, 120);
      let best = null;
      for (const p of near) {
        let radius = 0;
        for (let d = 4; d <= 80; d += 4) {
          let ok = true;
          for (let a = 0; a < 8; a++) {
            if (!same(p.x + Math.cos(a * Math.PI / 4) * d, p.y + Math.sin(a * Math.PI / 4) * d)) { ok = false; break; }
          }
          if (!ok) break;
          radius = d;
        }
        if (!best || radius > best.radius) best = {x: p.x, y: p.y, radius};
      }
      if (best) picked[key] = best;
    }
    return picked;
  }

  const picked = pickCenters();
  if (scenario === 'head' && !picked.head) throw new Error('没有找到 head 安全区');
  if (scenario === 'tail' && !picked.tail) throw new Error('没有找到 tail 安全区');
  const pawCenter = picked['paw-left'] || picked['paw-right'];
  if (scenario === 'paw' && !pawCenter) throw new Error('没有找到 paw 安全区');

  function toClient(world) {
    const body = m.scene.body.part.bounds;
    const pivot = {x: body.x + body.w * 0.5, y: body.y + body.h * 0.62};
    const breath = 1 + Math.sin(m.state.t * Math.PI * 2 * m.P.breathSpeed) * m.P.breathAmp;
    return {
      x: rect.left + (m.cam.tx + m.cam.s * (pivot.x + (world.x - pivot.x) * breath)) / m.cam.cw * rect.width,
      y: rect.top + (m.cam.ty + m.cam.s * (pivot.y + (world.y - pivot.y) * breath)) / m.cam.ch * rect.height,
    };
  }

  const centers = {
    head: picked.head ? toClient(picked.head) : null,
    tail: picked.tail ? toClient(picked.tail) : null,
    paw: pawCenter ? toClient(pawCenter) : null,
  };

  const pointerId = 97;
  const pointerBase = {pointerId, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true};
  let pointerDown = false;
  const press = point => {
    pointerDown = true;
    wrap.dispatchEvent(new PointerEvent('pointerdown', {...pointerBase, button: 0, buttons: 1, clientX: point.x, clientY: point.y}));
  };
  const drag = point => {
    wrap.dispatchEvent(new PointerEvent('pointermove', {...pointerBase, button: -1, buttons: 1, clientX: point.x, clientY: point.y}));
  };
  const release = () => {
    pointerDown = false;
    window.dispatchEvent(new PointerEvent('pointerup', {...pointerBase, button: 0, buttons: 0}));
  };
  function targetAt(t) {
    if (scenario === 'idle') return null;
    if (scenario === 'head') {
      return {x: centers.head.x + 26 * Math.sin(2 * Math.PI * t / 0.25), y: centers.head.y + 5 * Math.sin(2 * Math.PI * t / 1.0)};
    }
    if (scenario === 'tail') {
      return {x: centers.tail.x + 32 * Math.cos(2 * Math.PI * t / 0.40), y: centers.tail.y + 32 * Math.sin(2 * Math.PI * t / 0.40)};
    }
    const c = t % 1.1;
    if (c >= 0.84) return null;
    if (c < 0.28) return {x: centers.paw.x, y: centers.paw.y + 82 * (c / 0.28)};
    if (c < 0.78) return {x: centers.paw.x + 10 * Math.sin((c - 0.28) * 18), y: centers.paw.y + 82 + 8 * Math.sin((c - 0.28) * 12)};
    return {x: centers.paw.x, y: centers.paw.y + 82};
  }

  return await new Promise(resolve => {
    const frames = [];
    let started = false;
    let startAt = 0;
    let measuring = false;
    let finished = false;
    let moves = 0;
    let zoneSamples = 0;
    let zoneHits = 0;
    const expectedZone = scenario === 'head' ? 'head' : scenario === 'tail' ? 'tail' : scenario === 'paw' ? 'paw' : null;

    function finish() {
      if (finished) return;
      finished = true;
      window.__benchRecording = false;
      if (pointerDown) release();
      const gaps = frames.slice(1).map((t, i) => t - frames[i]);
      const span = frames.length > 1 ? frames[frames.length - 1] - frames[0] : 0;
      const sortedGaps = gaps.slice().sort((a, b) => a - b);
      const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.ceil(arr.length * p) - 1)] : 0;
      resolve({
        scenario,
        frames: frames.length,
        durationMs: +span.toFixed(1),
        fps: +(gaps.length ? gaps.length * 1000 / span : 0).toFixed(2),
        gapP50: +pct(sortedGaps, 0.5).toFixed(2),
        gapP95: +pct(sortedGaps, 0.95).toFixed(2),
        gapMax: +(gaps.length ? Math.max(...gaps) : 0).toFixed(2),
        slow25Pct: +(100 * gaps.filter(g => g > 25).length / Math.max(1, gaps.length)).toFixed(1),
        slow33Pct: +(100 * gaps.filter(g => g > 33.4).length / Math.max(1, gaps.length)).toFixed(1),
        pointerMoves: moves,
        zoneHitPct: zoneSamples ? +(100 * zoneHits / zoneSamples).toFixed(1) : null,
        centers,
        headWorld: picked.head ?? null,
        tailWorld: picked.tail ?? null,
        pawWorld: pawCenter ?? null,
      });
    }

    function tick(now) {
      if (finished) return;
      if (!started) { started = true; startAt = now; }
      const t = (now - startAt) / 1000;
      if (t >= warmup + seconds) { finish(); return; }
      if (!measuring && t >= warmup) {
        measuring = true;
        window.__benchCallbacks = [];
        window.__benchRecording = true;
      }
      if (measuring) {
        frames.push(now);
        // 先读上一帧应用处理后的 zone 命中，再送入本帧的新触点。
        if (expectedZone && pointerDown) {
          zoneSamples++;
          if (m.pointer.zone === expectedZone) zoneHits++;
        }
      }
      const target = targetAt(t);
      if (target && !pointerDown) press(target);
      else if (target) { drag(target); if (measuring) moves++; }
      else if (!target && pointerDown) release();
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
}

async function measureTouch(browser, bundle, scenario, {seconds, warmup}) {
  const context = await makeContext(browser);
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error.message)));
    await page.addInitScript(() => {
      window.__benchCallbacks = [];
      window.__benchRecording = false;
      const original = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => original(time => {
        const start = performance.now();
        callback(time);
        const end = performance.now();
        if (window.__benchRecording) window.__benchCallbacks.push(end - start);
      });
    });
    await page.goto(`${fileUrl(bundle)}${TOUCH_QUERY}`, {waitUntil: 'domcontentloaded'});
    await page.waitForFunction(() => document.documentElement.dataset.meraReady === 'true', null, {timeout: 30000});
    await page.waitForTimeout(300);
    const result = await page.evaluate(runTouch, {scenario, seconds, warmup});
    const callbacks = await page.evaluate(() => window.__benchCallbacks || []);
    // 每帧有两类回调（应用 frame 与基准驱动）：按 rAF 帧数摊平得到每帧 JS 耗时。
    result.frameJsMeanMs = round(callbacks.reduce((sum, value) => sum + value, 0) / Math.max(1, result.frames), 2);
    result.callbackP95Ms = round(percentile(callbacks, 0.95), 2);
    result.errors = errors;
    return result;
  } finally {
    await context.close();
  }
}

function summarizeCold(samples) {
  const ready = samples.map(s => s.readyAt).filter(Number.isFinite);
  const longMax = samples.map(s => Math.max(0, ...s.longTasks.map(t => t.duration)));
  return {
    readyMedianMs: round(median(ready), 1),
    readyMinMs: round(Math.min(...ready), 1),
    readyMaxMs: round(Math.max(...ready), 1),
    readyValuesMs: ready.map(v => round(v, 1)),
    longestTaskMedianMs: round(median(longMax), 1),
    errors: samples.flatMap(s => s.errors),
    allReady: samples.every(s => s.ready === 'true' && s.isReady),
  };
}

function summarizeTouch(samples) {
  const keys = ['fps', 'gapP50', 'gapP95', 'gapMax', 'slow25Pct', 'slow33Pct', 'frameJsMeanMs', 'callbackP95Ms', 'zoneHitPct'];
  const out = {rounds: samples.length};
  for (const key of keys) {
    const values = samples.map(s => s[key]).filter(Number.isFinite);
    if (values.length) out[`${key}Median`] = round(median(values), 2);
  }
  out.pointerMovesMedian = round(median(samples.map(s => s.pointerMoves)), 1);
  out.fpsValues = samples.map(s => round(s.fps, 2));
  out.errors = samples.flatMap(s => s.errors);
  return out;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const bundles = {};
  if (options.baseline) bundles.baseline = options.baseline;
  if (options.candidate) bundles.candidate = options.candidate;
  const names = Object.keys(bundles);
  const out = options.out || `/tmp/mera-pet-bench-${Date.now()}`;
  fs.mkdirSync(out, {recursive: true});
  const report = {
    createdAt: new Date().toISOString(),
    viewport: VIEWPORT, deviceScaleFactor: DPR,
    options: {...options},
    bundles: Object.fromEntries(names.map(name => [name, {
      path: bundles[name], sha256: fileHash(bundles[name]), bytes: fs.statSync(bundles[name]).size,
    }])),
    cold: {}, touch: {},
  };
  console.log(`输出目录 ${out}`);
  for (const name of names) console.log(`${name}: ${bundles[name]} sha256=${report.bundles[name].sha256.slice(0, 12)}…`);

  if (options.mode !== 'touch') {
    for (const name of names) {
      if (options.coldWarmup > 0) await coldPass(bundles[name], {theme: options.theme, measure: false});
      const samples = [];
      for (let i = 0; i < options.coldSamples; i++) {
        const sample = await coldPass(bundles[name], {theme: options.theme, measure: true});
        samples.push(sample);
        console.log(`cold ${name} ${i + 1}/${options.coldSamples}: ready ${round(sample.readyAt, 1)}ms · longest task ${round(Math.max(0, ...sample.longTasks.map(t => t.duration)), 1)}ms`);
      }
      report.cold[name] = {samples, summary: summarizeCold(samples)};
    }
  }

  if (options.mode !== 'cold') {
    for (const scenario of options.scenarios) {
      const bag = report.touch[scenario] ||= {};
      for (const name of names) bag[name] = [];
      // 每个场景共用一个浏览器进程（每次测量仍用全新 context/page），省去反复启动开销。
      const browser = await launchChromium();
      try {
        for (let roundIndex = 0; roundIndex < options.touchRounds; roundIndex++) {
          const order = roundIndex % 2 ? names.slice().reverse() : names.slice(); // 奇偶轮反向，抵消温度/缓存漂移
          for (const name of order) {
            const sample = await measureTouch(browser, bundles[name], scenario, {seconds: options.seconds, warmup: options.warmup});
            bag[name].push(sample);
            console.log(`touch ${scenario} round ${roundIndex + 1}/${options.touchRounds} ${name}: ${sample.fps} fps · p95 ${sample.gapP95}ms · hit ${sample.zoneHitPct}%`);
          }
        }
      } finally { await browser.close(); }
      for (const name of names) bag[`${name}Summary`] = summarizeTouch(bag[name]);
    }
  }

  console.log('\n===== 冷启（navigationStart → mera-ready，ms）=====');
  for (const name of names) {
    if (!report.cold[name]) continue;
    const s = report.cold[name].summary;
    console.log(`${name.padEnd(9)} 中位 ${s.readyMedianMs} · 范围 ${s.readyMinMs}–${s.readyMaxMs} · 最长任务中位 ${s.longestTaskMedianMs}`);
  }
  if (Object.keys(report.touch).length) {
    console.log('\n===== 持续触控（各轮中位）=====');
    for (const scenario of Object.keys(report.touch)) {
      for (const name of names) {
        const s = report.touch[scenario][`${name}Summary`];
        const hit = Number.isFinite(s.zoneHitPctMedian) ? ` · 命中 ${s.zoneHitPctMedian}%` : '';
        console.log(`${scenario.padEnd(4)} ${name.padEnd(9)} FPS ${s.fpsMedian} · P50 ${s.gapP50Median}ms · P95 ${s.gapP95Median}ms · >33ms ${s.slow33PctMedian}%${hit} · JS/帧 ${s.frameJsMeanMsMedian}ms`);
      }
    }
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n已写入 ${path.join(out, 'report.json')}`);
  const failed = names.some(name => (report.cold[name]?.summary.errors.length ?? 0) ||
    Object.values(report.touch).some(sc => sc[name].some(r => r.errors.length)) ||
    (report.cold[name] && !report.cold[name].summary.allReady));
  if (failed) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exit(1); });
