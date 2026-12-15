// Offline Chromium mobile motion measurement. Run from the repository root:
//   node tools/check-motion-speed.cjs /tmp/mera-motion [idle auto slow fast tail]
//   MERA_QA_BUNDLE=dist/mera-r10.html node tools/check-motion-speed.cjs /tmp/mera-r10-motion
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { resolve, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { launchChromium } = require('./check-headless-gl.cjs');
const { viewports } = require('./check-native-svg.cjs');

const modes = ['idle', 'auto', 'slow', 'fast', 'tail'];
const viewport = { ...viewports.mobile, offline: true };
const sampleMs = 5000;
const round = value => Number(value.toFixed(2));

async function within(work, ms, label) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => work(controller.signal)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`${label}在 ${ms} ms 内未完成`);
          reject(error);
          controller.abort(error);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function playTouch(page, session, mode, signal, dispatched) {
  const send = (kind, point) => {
    signal.throwIfAborted();
    if (point) {
      const { width, height } = viewport.viewport;
      assert(point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height, `触点超出视口 ${point}`);
    }
    const touchPoints = point ? [{ x: point[0], y: point[1], id: 1 }] : [];
    dispatched[kind].sent++;
    return session.send('Input.dispatchTouchEvent', { type: kind, touchPoints }).then(() => {
      dispatched[kind].acknowledged++;
    });
  };
  const worldToScreen = point => page.evaluate(([x, y]) => {
    const matrix = document.querySelector('#stage [data-mera-breath]').getScreenCTM();
    const screen = new DOMPoint(x, y).matrixTransform(matrix);
    return [screen.x, screen.y];
  }, point);
  const wait = ms => delay(ms, undefined, { signal });
  if (mode === 'tail') {
    for (let i = 0; i < 3; i++) {
      await send('touchStart', await worldToScreen([806, 523]));
      await wait(470);
      await send('touchMove', await worldToScreen([746, 568]));
      await wait(460);
      await send('touchEnd');
      await wait(640);
    }
    return;
  }

  await send('touchStart', await worldToScreen([375, 310]));
  const frequency = mode === 'fast' ? 15 : 3;
  const start = performance.now();
  const pending = [];
  let deliveryError;
  for (let i = 0; i <= 290; i++) {
    if (deliveryError) throw deliveryError;
    const t = i / 60;
    await wait(Math.max(0, start + t * 1000 - performance.now()));
    const point = [160 + Math.sin(t * frequency) * 45, 354 + Math.cos(10 * t) * 8];
    pending.push(send('touchMove', point).catch(error => { deliveryError ||= error; }));
  }
  await within(() => Promise.all(pending), 15000, '触摸移动队列');
  if (deliveryError) throw deliveryError;
  await send('touchEnd');
}

async function startRecording(page, duration) {
  await page.evaluate(duration => {
    const m = window.__mera;
    const stage = document.getElementById('stage');
    const workspace = stage.closest('.wrap');
    const breath = stage.querySelector('[data-mera-breath]');
    const body = breath.querySelector('[data-part="body"]');
    const sample = window.qaMotionSpeed = { frames: [], events: [], done: false };
    const hit = () => m.hitTestAt(m.pointer.x, m.pointer.y)?.id ?? null;
    function recordInput(event) {
      if (event.pointerType !== 'touch') return;
      const p = m.pointer;
      const processed = p.active && p.id === event.pointerId;
      // Runs after the original stage/.wrap handler. Use its world coordinates,
      // not CSS pixels or pointer.zone (the latter can include near misses).
      sample.events.push({
        type: event.type, timestamp: event.timeStamp, trusted: event.isTrusted,
        x: event.clientX, y: event.clientY, processed,
        part: processed && /pointerdown|pointermove/.test(event.type) ? hit() : null,
        coalesced: event.getCoalescedEvents?.().length ?? 0,
      });
    }
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      workspace.addEventListener(type, recordInput);
    }
    requestAnimationFrame(function measure(timestamp) {
      const { pointer: p, state, mood } = m;
      sample.frames.push({
        timestamp, t: state.t, active: p.active, auto: state.autoPet, zone: p.zone,
        x: p.x, y: p.y, eyes: mood.eyes, tailBlink: mood.poutBlink,
        autoPart: state.autoPet && p.active ? hit() : null,
        pose: [stage.style.transform, breath.getAttribute('transform'), body?.getAttribute('transform')],
      });
      if (timestamp - sample.frames[0].timestamp >= duration) sample.done = true;
      else requestAnimationFrame(measure);
    });
  }, duration);
  await page.waitForFunction(() => window.qaMotionSpeed.frames.length > 0, null, { timeout: 5000 });
}

function countBy(values) {
  const counts = Object.create(null);
  for (const value of values) counts[value ?? 'miss'] = (counts[value ?? 'miss'] ?? 0) + 1;
  return counts;
}

function summarize(sample, dispatched) {
  const { frames, events } = sample;
  const first = frames[0];
  const last = frames.at(-1);
  const durationMs = last.timestamp - first.timestamp;
  const intervals = frames.slice(1).map((frame, i) => frame.timestamp - frames[i].timestamp);
  const sorted = intervals.slice().sort((a, b) => a - b);
  const inWindow = events.filter(e => e.timestamp >= first.timestamp && e.timestamp <= last.timestamp);
  const contacts = inWindow.filter(e => e.trusted && e.processed && (e.type === 'pointerdown' || e.type === 'pointermove'));
  const active = frames.filter(frame => frame.active);
  const origin = active[0];
  return {
    fps: round(intervals.length * 1000 / durationMs), durationMs: round(durationMs),
    frameCount: intervals.length, p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    slowFrames: intervals.filter(ms => ms > 25).length,
    eyesPeak: round(Math.max(...frames.map(frame => frame.eyes))),
    tailBlinkPeak: round(Math.max(...frames.map(frame => frame.tailBlink ?? 0))),
    physicsSeconds: round(last.t - first.t), renderedPoses: new Set(frames.map(frame => JSON.stringify(frame.pose))).size,
    input: {
      dispatched, delivered: countBy(events.map(e => e.type)), inWindow: countBy(inWindow.map(e => e.type)),
      coalescedInWindow: inWindow.reduce((n, event) => n + event.coalesced, 0),
      activeFrames: active.length, pointerTravel: round(Math.max(0, ...active.map(f => Math.hypot(f.x - origin.x, f.y - origin.y)))),
      zones: countBy(active.map(frame => frame.zone)), touchSamples: contacts.length,
      touchHits: contacts.filter(e => e.part).length, touchParts: countBy(contacts.map(e => e.part)),
      autoHits: active.filter(frame => frame.autoPart).length,
      autoParts: countBy(active.filter(frame => frame.auto).map(frame => frame.autoPart)),
    },
    samples: sample,
  };
}

function validate(mode, data, errors, network) {
  assert.deepEqual(network, [], `离线场景请求了 HTTP 资源 ${network.join(', ')}`);
  assert.deepEqual(errors, [], '页面或资源加载出错');
  const { samples, input } = data;
  assert(samples.done && samples.frames.at(-1).timestamp - samples.frames[0].timestamp >= sampleMs &&
    samples.frames.slice(1).every((frame, i) => frame.timestamp > samples.frames[i].timestamp) &&
    Number.isFinite(data.fps) && Number.isFinite(data.eyesPeak), '缺少有效的 5 秒 rAF 样本');
  assert(data.physicsSeconds > 0 && data.renderedPoses > 1, '物理未运行或实际 SVG 姿态未变化');
  if (mode === 'idle') {
    assert.equal(input.activeFrames, 0, '待机场景意外收到输入');
  } else if (mode === 'auto') {
    assert(samples.frames.every(f => f.auto) && input.pointerTravel > 5 && input.autoHits > 0, '自动摸头未移动或未实际命中');
  } else {
    const touches = mode === 'tail' ? 3 : 1;
    const expectedMoves = mode === 'tail' ? 3 : 291;
    assert(samples.events.every(e => e.trusted && e.type !== 'pointercancel'), '触摸不可信或被取消');
    assert(input.delivered.pointerdown === touches && input.delivered.pointerup === touches &&
      input.dispatched.touchMove.acknowledged === expectedMoves && input.inWindow.pointermove > 0 &&
      input.pointerTravel > 5, '实测窗口内未收到完整、有效的触摸轨迹');
    assert(mode === 'tail' ? input.touchParts.tail > 0 : input.touchHits > 0, '实际触点未命中场景目标');
  }
}

async function runCase(context, address, mode) {
  const page = await context.newPage();
  const errors = [];
  const network = [];
  const dispatched = Object.fromEntries(['touchStart', 'touchMove', 'touchEnd'].map(kind => [kind, { sent: 0, acknowledged: 0 }]));
  const result = { mode, ok: false, errors, network };
  let session;
  page.on('request', request => { if (/^https?:/i.test(request.url())) network.push(request.url()); });
  page.on('requestfailed', request => errors.push(`${request.failure()?.errorText}: ${request.url()}`));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('crash', () => errors.push('页面进程崩溃'));
  try {
    await page.goto(address.href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.__mera?.hitTestAt && !document.querySelector('#loading'), null, { timeout: 30000 });
    result.page = await page.evaluate(() => ({
      protocol: location.protocol, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      stage: document.getElementById('stage').localName, quality: document.querySelector('#quality').value,
    }));
    const { protocol, width, height, dpr, stage } = result.page;
    assert.deepEqual([protocol, width, height, dpr, stage], ['file:', 390, 844, 2, 'svg']);
    if (mode === 'auto') await page.locator('#btnAuto').tap({ timeout: 5000 });
    const manual = mode === 'slow' || mode === 'fast' || mode === 'tail';
    if (manual) session = await within(() => context.newCDPSession(page), 5000, '创建 CDP 会话');
    await delay(1200);
    await within(async signal => {
      await startRecording(page, sampleMs);
      if (session) await playTouch(page, session, mode, signal, dispatched);
      await page.waitForFunction(() => window.qaMotionSpeed.done, null, { timeout: 12000 });
      const sample = await page.evaluate(() => window.qaMotionSpeed);
      result.data = summarize(sample, dispatched);
      validate(mode, result.data, errors, network);
    }, 25000, `${mode} 场景采样`);
    result.ok = true;
  } catch (error) {
    result.error = error.stack;
    result.dispatched = dispatched;
  } finally {
    // Closing the page also releases touch capture if a sequence was interrupted.
    try {
      if (session) await within(() => session.detach(), 3000, '关闭 CDP 会话');
    } catch (error) {
      result.cleanupError = error.message;
      result.ok = false;
    } finally {
      try { await within(() => page.close(), 5000, '关闭采样页面'); }
      catch (error) {
        result.cleanupError = [result.cleanupError, error.message].filter(Boolean).join(' / ');
        result.ok = false;
      }
    }
  }
  return result;
}

function print(result) {
  const { mode, ok, data } = result;
  const s = data?.input;
  const numbers = data ? ` | ${data.fps} rAF/s | P95 ${data.p95Ms} ms | >25 ms ${data.slowFrames} | eyes ${data.eyesPeak} | active ${s.activeFrames}/${data.frameCount + 1} | touch hits ${s.touchHits}/${s.touchSamples} (tail ${s.touchParts.tail ?? 0}) | auto hits ${s.autoHits} | moves ${s.inWindow.pointermove ?? 0}/${s.dispatched.touchMove.sent}` : '';
  const error = ok ? '' : ` | ${(result.cleanupError || result.error || '场景失败').split('\n')[0]}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${mode}${numbers}${error}`);
}

async function main() {
  const [output, ...requested] = process.argv.slice(2);
  if (!output || output === '--help' || output === '-h') {
    console.log('用法: node tools/check-motion-speed.cjs <输出目录> [idle auto slow fast tail]');
    if (!output) process.exitCode = 1;
    return;
  }
  const cases = requested.length ? requested : modes;
  for (const mode of cases) assert(modes.includes(mode), `未知场景 ${mode}`);
  const bundle = process.env.MERA_QA_BUNDLE ? resolve(process.env.MERA_QA_BUNDLE) : resolve(__dirname, '../dist/mera-lab.html');
  const address = pathToFileURL(bundle);
  address.searchParams.set('debug', '1');
  const sha256 = createHash('sha256').update(await fs.readFile(bundle)).digest('hex');
  const directory = resolve(output);
  await fs.mkdir(directory, { recursive: true });
  const reportPath = join(directory, 'report.json');
  const report = { bundle, sha256, url: address.href, viewport, sampleMs, slowFrameMs: 25, cases: [] };
  let browser, context;
  try {
    browser = await launchChromium();
    report.browser = browser.version();
    context = await browser.newContext(viewport);
    for (const mode of cases) {
      const result = await runCase(context, address, mode);
      report.cases.push(result);
      print(result);
      if (!result.ok) process.exitCode = 1;
    }
    assert.equal(createHash('sha256').update(await fs.readFile(bundle)).digest('hex'), sha256, '运行期间构建包发生变更');
  } catch (error) {
    report.error = error.stack;
    throw error;
  } finally {
    try {
      if (context) await within(() => context.close(), 5000, '关闭浏览器上下文');
    } finally {
      try {
        if (browser) await within(() => browser.close(), 5000, '关闭浏览器');
      } finally {
        await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
        console.log(reportPath);
      }
    }
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
