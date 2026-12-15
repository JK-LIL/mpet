// Browser-side assertions and rendering observations for check-native-svg.cjs.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function structure(page) {
  const data = await page.evaluate(() => {
    const stage = document.querySelector('#stage');
    const elements = Array.from(stage.querySelectorAll('*'));
    const ids = elements.filter(el => el.id).map(el => el.id);
    const known = new Set(ids);
    const refs = elements.flatMap(el => Array.from(el.attributes).flatMap(attr => {
      const urls = Array.from(attr.value.matchAll(/url\(\s*['"]?([^\s)'"\]]+)/g), match => match[1]);
      if (attr.localName === 'href') urls.push(attr.value);
      return urls;
    }));
    return {
      namespace: stage.namespaceURI, stage: stage.localName,
      parts: Array.from(stage.querySelectorAll('g[data-part]'), el => el.getAttribute('data-part')),
      forbidden: Array.from(document.querySelectorAll('canvas, img, image, feImage, foreignObject'), el => el.localName),
      glAttempts: window.qaContextRequests || [], svgRenderer: !!window.__mera.svgRenderer,
      duplicateIds: ids.length - known.size,
      brokenRefs: [...new Set(refs.filter(ref => !ref.startsWith('#') || !known.has(ref.slice(1))))],
      renderedPaths: stage.querySelectorAll('g[data-part] path').length,
    };
  });
  assert.equal(data.namespace, 'http://www.w3.org/2000/svg');
  assert.equal(data.stage, 'svg');
  assert.equal(new Set(data.parts).size, 15);
  assert.equal(data.parts.length, 15);
  assert(data.svgRenderer && data.renderedPaths > 0);
  assert.deepEqual(data.forbidden, []);
  assert.deepEqual(data.glAttempts, []);
  assert.equal(data.duplicateIds, 0);
  assert.deepEqual(data.brokenRefs, []);
  return data;
}

// Measure paths in the breathing group's space so camera and breathing cancel
// while transforms on a part or any of its descendants remain visible.
async function geometry(page, ids, continuousOnly = false) {
  return page.evaluate(({ ids, continuousOnly }) => {
    const m = window.__mera;
    const breath = document.querySelector('#stage [data-mera-breath]');
    const inverse = breath.getScreenCTM().inverse();
    const result = {};
    for (const id of ids) {
      const group = breath.querySelector(`g[data-part="${id}"]`);
      const paths = Array.from(group.querySelectorAll('path')).filter(el => !el.closest('defs, clipPath, mask'));
      const continuous = continuousOnly ? paths.filter(el => (el.getAttribute('d').match(/[Mm]/g) || []).length === 1) : paths;
      const selected = continuous.filter((_, i) => i % Math.max(1, Math.floor(continuous.length / 70)) === 0);
      const points = [];
      for (const el of selected) {
        const length = el.getTotalLength();
        if (length <= 0) continue;
        const matrix = inverse.multiply(el.getScreenCTM());
        for (const fraction of [0, 0.27, 0.63, 0.91]) {
          const p = el.getPointAtLength(length * fraction).matrixTransform(matrix);
          points.push([p.x, p.y]);
        }
      }
      const item = m.scene.items.find(it => it.id === id);
      const mesh = item?.mesh?.parts ?? [];
      const box = group.getBBox();
      const groupMatrix = inverse.multiply(group.getScreenCTM());
      const corners = [
        [box.x, box.y], [box.x + box.width, box.y],
        [box.x, box.y + box.height], [box.x + box.width, box.y + box.height],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(groupMatrix));
      const xs = corners.map(p => p.x);
      const ys = corners.map(p => p.y);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      result[id] = {
        pathCount: paths.length, points,
        invalid: points.filter(p => !p.every(Number.isFinite)).length + mesh.filter(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)).length,
        meshMax: Math.max(0, ...mesh.map(p => Math.hypot(p.x - p.ox, p.y - p.oy))),
        bounds: [left, top, Math.max(...xs) - left, Math.max(...ys) - top],
      };
    }
    return result;
  }, { ids, continuousOnly });
}

function compareGeometry(before, after) {
  return Object.fromEntries(Object.entries(after).map(([id, b]) => {
    const a = before[id];
    assert.equal(b.invalid, 0, `${id}: non-finite geometry`);
    assert.equal(b.pathCount, a.pathCount, `${id}: path count changed`);
    assert.equal(b.points.length, a.points.length, `${id}: path samples changed`);
    assert(b.points.length > 0, `${id}: no path geometry`);
    const moves = b.points.map((p, i) => Math.hypot(p[0] - a.points[i][0], p[1] - a.points[i][1]));
    const hi = Math.max(...moves);
    const lo = Math.min(...moves);
    const uniqueDisplacement = Math.max(...b.points.map((p, i) => {
      const q = a.points[i];
      return Math.hypot(p[0] - q[0] - b.points[0][0] + a.points[0][0], p[1] - q[1] - b.points[0][1] + a.points[0][1]);
    }));
    return [id, { pathCount: b.pathCount, max: hi, min: lo, local: uniqueDisplacement, meshMax: b.meshMax, bounds: b.bounds }];
  }));
}

async function renderHealth(page) {
  const health = await page.evaluate(() => {
    const m = window.__mera;
    return m.scene.items.filter(i => i.mesh).map(({ id, mesh }) => ({
      id, count: mesh.parts.length,
      bad: mesh.parts.filter(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)).length,
      max: Math.max(...mesh.parts.map(p => Math.hypot(p.x - p.ox, p.y - p.oy))),
    }));
  });
  assert(health.length > 5 && health.every(part => part.bad === 0 && part.max < 750), `网格异常 ${JSON.stringify(health)}`);
  return health;
}

async function visibleParts(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('#stage g[data-part]'))
    .filter(el => getComputedStyle(el).display !== 'none').map(el => el.getAttribute('data-part')));
}

async function svgExpression(page) {
  return page.evaluate(() => {
    const stage = document.querySelector('#stage');
    const expression = Array.from(stage.querySelectorAll('[data-expr]'));
    function alpha(el) {
      let total = 1;
      for (let node = el; node && node !== stage; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (css.display === 'none' || css.visibility === 'hidden') return 0;
        total *= Number(css.opacity);
      }
      return total;
    }
    const mouths = expression.filter(el => el.getAttribute('data-expr') === 'mouth-main')
      .map(el => ({ d: el.getAttribute('d'), alpha: alpha(el), runtime: !!el.closest('[data-expr-runtime="mouth"]') }));
    const layers = Object.fromEntries(['eyes-open', 'eyes-closed', 'eyes-pout'].map(id => {
      const group = stage.querySelector(`g[data-part="${id}"]`);
      return [id, group ? alpha(group) : 0];
    }));
    const apertures = Array.from(stage.querySelectorAll('path[data-expr-runtime="aperture"], path[data-expr="aperture"]'))
      .map(el => {
        const eye = el.closest('[data-expr="eye-left"], [data-expr="eye-right"]');
        const iris = eye?.querySelector('[data-expr="iris"]');
        const clip = iris?.getAttribute('clip-path')?.match(/#([^)]*)/)?.[1];
        return {
          d: el.getAttribute('d'), alpha: alpha(el), height: el.getBBox().height,
          side: eye?.getAttribute('data-expr'), part: el.closest('g[data-part]')?.getAttribute('data-part'),
          clipD: clip ? document.getElementById(clip)?.querySelector('path')?.getAttribute('d') : null,
        };
      });
    const lids = expression.filter(el => el.getAttribute('data-expr') === 'lid').map(el => ({ alpha: alpha(el), d: el.getAttribute('d') }));
    const brows = expression.filter(el => el.getAttribute('data-expr') === 'brow')
      .map(el => ({ d: el.getAttribute('d'), alpha: alpha(el) }));
    return { mouths, layers, apertures, brows, lids, mood: { ...window.__mera.mood } };
  });
}

async function digestPng(data) { return createHash('sha256').update(data).digest('hex'); }

async function nativeCases(context, url, folder, check, { open, makeInput, mobile }) {
  const ids = ['body', 'ears', 'chest-ruff', 'tail', 'hair-wings'];
  const ready = { set: 'breathAmp:0' };
  await check('SVG DOM、部件、引用及无 Canvas/WebGL', () => open(context, url, {}, structure));
  await check('按压改变实际 SVG 几何并回弹', async () => {
    const before = await open(context, url, { ...ready, probe: 'idle', steps: 1, static: 1 }, page => geometry(page, ids));
    const pressed = await open(context, url, { ...ready, probe: 'press', steps: 90, px: 375, py: 350 }, async page => {
      await page.screenshot({ path: path.join(folder, 'geometry-pressed.png'), scale: 'css' });
      return geometry(page, ids);
    });
    const delta = compareGeometry(before, pressed);
    for (const id of ['body', 'ears', 'chest-ruff']) assert(delta[id].max > 0.25 && delta[id].local > 0.1, `${id}: ${JSON.stringify(delta[id])}`);
    const tail = await open(context, url, { ...ready, probe: 'tail', steps: 60 }, page => geometry(page, ids));
    const tailDelta = compareGeometry(before, tail).tail;
    assert(tailDelta.local > 2, '躲尾只更新了状态，没有更新 SVG 局部几何');
    const released = await open(context, url, { ...ready, probe: 'rub', steps: 90, release: 150 }, async page => {
      assert(await page.evaluate(() => !window.__mera.pointer.active && window.__mera.mood.pout < 0.1));
      return geometry(page, ids);
    });
    const rest = compareGeometry(before, released);
    assert(rest.tail.max < Math.max(12, compareGeometry(before, tail).tail.max / 5));
    return { delta, tail: compareGeometry(before, tail).tail, restored: rest };
  });
  await check('按压加长拖拽后网格和头发保持有限', () => open(context, url, { probe: 'dragdown', steps: 120 }, async page => {
    const mesh = await renderHealth(page);
    await structure(page);
    await page.screenshot({ path: path.join(folder, 'dragdown.png'), scale: 'css' });
    return mesh;
  }));
  await check('精度调整重建实际网格；界面重置释放形变', () => open(context, url, ready, async page => {
    const counts = {};
    for (const quality of ['1.8', '1', '0.7']) {
      await page.locator('#quality').selectOption(quality, { force: true });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const mesh = await renderHealth(page);
      counts[quality] = mesh.reduce((sum, p) => sum + p.count, 0);
      assert.equal(await page.locator('#stage g[data-part]').count(), 15);
    }
    assert(counts['1.8'] < counts['1'] && counts['1'] < counts['0.7'], JSON.stringify(counts));
    const result = await page.evaluate(() => {
      const m = window.__mera;
      m.state.frozen = true;
      const part = m.scene.items.find(i => i.id === 'body');
      const p = part.mesh.parts[0];
      p.x += 55;
      m.render();
      document.getElementById('btnReset').click();
      m.render();
      return { displaced: Math.hypot(p.x - p.ox, p.y - p.oy), pout: m.mood.pout };
    });
    assert(result.displaced < 0.01 && result.pout < 0.01, JSON.stringify(result));
    return { counts, result };
  }));
  await check('mesh、hide 和 only', async () => {
    const only = await open(context, url, { only: 'tail', mesh: 1 }, async page => {
      assert(await page.evaluate(() => window.__mera.state.showMesh));
      return visibleParts(page);
    });
    assert.deepEqual(only, ['tail']);
    const hidden = await open(context, url, { hide: 'ears,ahoge' }, visibleParts);
    assert(!hidden.includes('ears') && !hidden.includes('ahoge') && hidden.includes('body'));
    return { only, hidden };
  });
  await check('bench 显式标注测量阶段', () => open(context, url, { probe: 'bench' }, async page => {
    const hud = await page.locator('#hud').textContent();
    assert(/BENCH/.test(hud) && /idle|待机/i.test(hud) && /press|按压/i.test(hud) && /ms/.test(hud), hud);
    return { hud };
  }));
  await check('表情中间帧保持单一主嘴和双眼，口形、眼睑实际插值', async () => {
    const states = {};
    const previews = [['calm', 0, 0], ['quarter', 0.25, 0], ['half', 0.5, 0], ['near-pout', 0.99, 0],
      ['pout', 1, 0], ['pout-half-blink', 1, 0.5], ['pout-blink', 1, 1]];
    for (const [label, expressionPreview, eyePreview] of previews) {
      states[label] = await open(context, url, { probe: 'idle', steps: 1, set: `breathAmp:0,expressionPreview:${expressionPreview},eyePreview:${eyePreview}` }, async page => {
        const state = await svgExpression(page);
        const pixels = await page.screenshot({ path: path.join(folder, `${label}.png`), scale: 'css' });
        return { ...state, image: await digestPng(pixels) };
      });
    }
    await fs.writeFile(path.join(folder, 'expression.json'), JSON.stringify(states, null, 2));
    const mouth = {};
    const openEye = {};
    for (const [label, state] of Object.entries(states)) {
      const visibleMouths = state.mouths.filter(m => m.alpha > 0.15);
      assert.equal(visibleMouths.length, 1, `${label}: ${JSON.stringify(state.mouths)}`);
      assert(visibleMouths[0].runtime && visibleMouths[0].alpha >= 0.9 && visibleMouths[0].d, label);
      mouth[label] = visibleMouths[0].d;
      const apertures = state.apertures.filter(eye => eye.alpha > 0.15);
      if (label === 'pout-blink') {
        assert.equal(apertures.length, 0, label);
        assert.equal(state.lids.filter(lid => lid.alpha > 0.5 && lid.d).length, 2, label);
      } else {
        assert.deepEqual(apertures.map(eye => eye.side).sort(), ['eye-left', 'eye-right'], `${label}: visible apertures`);
        assert(apertures.every(eye => eye.height > 3 && eye.d && eye.clipD), `${label}: empty aperture or missing iris clip`);
        if (!['calm', 'pout'].includes(label)) {
          assert(apertures.every(eye => eye.d === eye.clipD), `${label}: iris clip must follow the actual aperture`);
        }
        openEye[label] = apertures.find(eye => eye.side === 'eye-left');
      }
    }
    const expressions = ['calm', 'quarter', 'half', 'near-pout', 'pout'];
    assert.equal(new Set(expressions.map(label => mouth[label])).size, expressions.length);
    assert.equal(new Set(expressions.map(label => openEye[label].d)).size, expressions.length);
    assert(openEye.calm.height > openEye.half.height && openEye.half.height > openEye.pout.height);
    assert(openEye['pout-half-blink'].height < openEye.pout.height * 0.85, 'blink must progressively compress the aperture');
    assert.equal(mouth.pout, mouth['pout-half-blink']);
    assert.equal(mouth.pout, mouth['pout-blink']);
    assert.equal(new Set(Object.values(states).map(s => s.image)).size, previews.length);
    return states;
  });
  await check('tailPet 与 fastPet 开关隔离', async () => {
    const tail = await open(context, url, { probe: 'rub', steps: 90, set: 'tailPet:0' }, page => page.evaluate(() => ({ pout: window.__mera.mood.pout, tail: window.__mera.mood.tailAmt })));
    const head = await open(context, url, { probe: 'fast', steps: 90, set: 'fastPet:0' }, page => page.evaluate(() => ({ eyes: window.__mera.mood.eyes, fast: window.__mera.mood.fastAmt })));
    assert(tail.pout < 0.05 && tail.tail < 0.05 && head.eyes < 0.1 && head.fast < 0.1);
    return { tail, head };
  });
  if (new URL(url).protocol === 'file:') {
    await check('离线实测 5 秒 rAF，采样期间仍可按压和移动', () =>
      open(context, url, ready, page => checkFpsSample(page, makeInput, mobile)));
  }
  if (mobile) await mobileCases(context, url, folder, check, open, makeInput);
}

async function checkFpsSample(page, makeInput, mobile) {
  const button = page.locator('#btnFpsSample');
  const input = await makeInput(page, mobile);
  await page.evaluate(() => {
    const button = document.querySelector('#btnFpsSample');
    const output = document.querySelector('#fpsSampleResult');
    button.addEventListener('click', event => {
      const sample = window.qaFpsSample = { trusted: event.isTrusted, started: performance.now(), timestamps: [] };
      requestAnimationFrame(function record(timestamp) {
        sample.timestamps.push(timestamp);
        if (output.textContent.trim() && !button.hasAttribute('aria-disabled')) {
          sample.elapsedMs = performance.now() - sample.started;
          sample.result = output.textContent.trim();
        } else {
          requestAnimationFrame(record);
        }
      });
    }, { capture: true, once: true });
  });
  if (mobile) await button.tap();
  else await button.click();
  assert.equal(await button.getAttribute('aria-disabled'), 'true', '5 秒采样按钮未进入采样状态');
  assert.equal((await page.locator('#fpsSampleResult').textContent()).trim(), '', '采样刚开始就显示了结果');

  const pointerState = () => page.evaluate(() => {
    const pointer = window.__mera.pointer;
    return {
      sampling: document.querySelector('#btnFpsSample').getAttribute('aria-disabled') === 'true',
      active: pointer.active, zone: pointer.zone, x: pointer.x, y: pointer.y, press: pointer.press,
      captured: pointer.id !== null && document.querySelector('.wrap').hasPointerCapture(pointer.id),
    };
  });
  await input.down([375, 350]);
  let pressed, moved;
  try {
    await page.waitForFunction(() => {
      const p = window.__mera.pointer;
      return p.active && p.zone !== 'none' && p.press > 0.1;
    }, null, { timeout: 2500 });
    pressed = await pointerState();
    assert(pressed.sampling && pressed.captured, JSON.stringify(pressed));
    await input.move([403, 360]);
    await page.waitForFunction(({ x, y }) => {
      const p = window.__mera.pointer;
      return p.active && Math.hypot(p.x - x, p.y - y) > 5;
    }, { x: pressed.x, y: pressed.y }, { timeout: 1500 });
    moved = await pointerState();
    assert(moved.sampling && moved.active && moved.captured, JSON.stringify({ pressed, moved }));
  } finally {
    await input.up();
  }
  const released = await pointerState();
  assert(released.sampling && !released.active && !released.captured, JSON.stringify(released));

  await page.waitForFunction(() => window.qaFpsSample?.result, null, { timeout: 20000 });
  const sample = await page.evaluate(() => window.qaFpsSample);
  const intervals = sample.timestamps.slice(1).map((timestamp, i) => timestamp - sample.timestamps[i]);
  const duration = sample.timestamps.at(-1) - sample.timestamps[0];
  assert(sample.trusted && sample.elapsedMs >= 4900 && duration >= 4900 && intervals.length > 0 &&
    intervals.every(ms => ms > 0), JSON.stringify(sample));
  const frames = intervals.length;
  const fps = 1000 * frames / duration;
  const p95Ms = intervals.slice().sort((a, b) => a - b)[Math.ceil(frames * 0.95) - 1];
  const slowFrames = intervals.filter(ms => ms > 25).length;
  const match = sample.result.match(/^(\d+\.\d) FPS · P95 (\d+\.\d) ms · >25 ms (\d+) 帧 · JS 均值 模拟 (\d+\.\d{2}) \/ 渲染 (\d+\.\d{2}) ms$/);
  assert(match, `5 秒采样输出格式异常 ${sample.result}`);
  const [uiFps, uiP95Ms, uiSlowFrames, simulateMs, renderMs] = match.slice(1).map(Number);
  const measured = { frames, fps, p95Ms, slowFrames, duration, elapsedMs: sample.elapsedMs };
  assert(Math.abs(uiFps - fps) <= Math.max(0.5, fps * 0.02) &&
    Math.abs(uiP95Ms - p95Ms) <= 1 && Math.abs(uiSlowFrames - slowFrames) <= 1 &&
    simulateMs > 0 && renderMs > 0, JSON.stringify({ result: sample.result, measured }));
  assert.equal(await button.getAttribute('aria-disabled'), null);
  assert.match(await button.textContent(), /再测\s*5\s*秒/);
  return { result: sample.result, measured, interaction: { pressed, moved, released } };
}

async function mobileCases(context, url, folder, check, open, makeInput) {
  await check('浏览器原生手机触摸：二次追躲、稳定与恢复', () => open(context, url, { set: 'breathAmp:0' }, async page => {
    const input = await makeInput(page, true);
    const events = await watchPointer(page);
    const pick = point => page.evaluate(([x, y]) => {
      const m = window.__mera;
      const group = m.scene.items.find(it => it.id === 'tail');
      const b = group.part.bounds;
      let best, cost = Infinity;
      for (let px = b.x - 250; px < b.x + b.w + 100; px += 15) {
        for (let py = b.y - 100; py < b.y + b.h + 160; py += 15) {
          const d = Math.hypot(px - x, py - y);
          if (d < cost && m.hitTestAt(px, py)?.id === 'tail') { best = [px, py]; cost = d; }
        }
      }
      return best;
    }, point);
    const first = await pick([800, 530]);
    assert(first, '没找到可触摸尾巴');
    const anchor = await geometry(page, ['tail'], true);
    const allBefore = await geometry(page, ['tail']);
    await input.down(first);
    await page.waitForFunction(() => window.__mera.tailDodge.amount > 0.1, null, { timeout: 3500 });
    await waitForTailPose(page);
    const moved = await geometry(page, ['tail'], true);
    const second = await pick([790, 560]);
    assert(second && Math.hypot(second[0] - first[0], second[1] - first[1]) > 10, JSON.stringify({ first, second }));
    await input.move(second);
    // 二次躲避可能在第一次停稳后继续收尾。先验证指尖已脱离，再测静止漂移。
    await page.waitForFunction(() => {
      const m = window.__mera;
      return m.pointer.active && !m.tailDodge.pausedForChase &&
        m.hitTestAt(m.pointer.x, m.pointer.y)?.id !== 'tail';
    }, null, { timeout: 4000 });
    await waitForTailPose(page);
    const caught = await geometry(page, ['tail'], true);
    await page.waitForTimeout(350);
    const stable = await geometry(page, ['tail'], true);
    const stillOnTail = await page.evaluate(() => {
      const m = window.__mera;
      return m.hitTestAt(m.pointer.x, m.pointer.y)?.id === 'tail';
    });
    await input.up();
    await page.waitForFunction(() => !window.__mera.pointer.active && window.__mera.tailDodge.amount < 0.002, null, { timeout: 7500 });
    const after = await geometry(page, ['tail'], true);
    await page.waitForTimeout(600);
    const recovered = await geometry(page, ['tail'], true);
    const allAfter = await geometry(page, ['tail']);
    const stats = await events();
    const initial = compareGeometry(anchor, moved).tail.max;
    const replanned = compareGeometry(moved, caught).tail.max;
    const jitter = compareGeometry(caught, stable).tail.max;
    const atPoseRest = compareGeometry(anchor, after).tail;
    const recovery = compareGeometry(anchor, recovered).tail;
    const remaining = recovery.max;
    const compoundPathRemaining = compareGeometry(allBefore, allAfter).tail.max;
    const details = { first, second, initial, replanned, jitter, atPoseRest, recovery, remaining, compoundPathRemaining, stillOnTail, events: stats };
    await fs.writeFile(path.join(folder, 'mobile-dodge.json'), JSON.stringify(details, null, 2));
    assert(initial > 6 && replanned > 4 && jitter < 20 && remaining < 15 && !stillOnTail, JSON.stringify(details));
    return details;
  }));
  await check('浏览器原生手机触摸：追蹭触发微恼并松手恢复', () => open(context, url, { set: 'breathAmp:0' }, async page => {
    const input = await makeInput(page, true);
    const events = await watchPointer(page);
    await input.down([805, 535]);
    await page.waitForFunction(() => window.__mera.tailDodge.amount > 0.1, null, { timeout: 3500 });
    await waitForTailPose(page);
    let center = await installRubTrace(page);
    const { width } = page.viewportSize();
    const pending = [];
    let deliveryError;
    const enqueue = promise => pending.push(promise.catch(error => { deliveryError ||= error; }));
    const started = performance.now();
    let queryPending = false;
    let nextCheck = 0;
    for (let ms = 0; ms < 1500; ms += 1000 / 30) {
      const wait = started + ms - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      if (ms >= nextCheck && !queryPending) {
        queryPending = true;
        nextCheck = ms + 55;
        enqueue(page.evaluate(() => window.qaRub.center).then(point => {
          center = point;
          queryPending = false;
        }));
      }
      const phase = (ms % 220) / 220;
      const offset = phase < 0.5 ? -27 + 108 * phase : 81 - 108 * phase;
      const x = Math.min(width - 3, Math.max(3, center[0] + offset));
      enqueue(input.moveScreen([x, center[1]]));
    }
    let moveQueueTimer;
    try {
      await Promise.race([
        Promise.all(pending),
        new Promise((_, reject) => {
          moveQueueTimer = setTimeout(() => reject(new Error('追蹭触摸移动队列在 15 秒内未处理完成')), 15000);
        }),
      ]);
    } finally {
      clearTimeout(moveQueueTimer);
    }
    if (deliveryError) throw deliveryError;
    await input.up();
    const stats = await events();
    await page.waitForFunction(() => !window.__mera.pointer.active && window.__mera.mood.pout < 0.05, null, { timeout: 9000 });
    const trace = await page.evaluate(() => {
      window.qaRub.active = false;
      return window.qaRub;
    });
    const hits = trace.samples.filter(s => s.contact).length;
    const trips = trace.samples.filter(s => s.triggered).length;
    const details = { peak: trace.peak, hits, trips, stats, trace };
    await fs.writeFile(path.join(folder, 'mobile-rub.json'), JSON.stringify(details, null, 2));
    assert(trace.peak > 0.65 && stats.moves >= 6 && hits >= 6 && trips >= 1,
      JSON.stringify({ peak: trace.peak, hits, trips, stats }));
    return { peak: trace.peak, hits, trips, stats };
  }));
}

async function waitForTailPose(page) {
  await page.waitForFunction(() => {
    const { current, target } = window.__mera.tailDodge;
    return Math.abs(current.angle - target.angle) < 0.02 && Math.abs(current.down - target.down) < 4 &&
      Math.abs(current.root - target.root) < 4;
  }, null, { timeout: 5000 });
}

async function installRubTrace(page) {
  return page.evaluate(() => {
    const m = window.__mera;
    const inverse = document.querySelector('[data-mera-breath]').getScreenCTM().inverse();
    const home = new DOMPoint(805, 535).matrixTransform(inverse.inverse());
    const hit = (x, y) => {
      if (x < 8 || x > innerWidth - 8 || y < 8 || y > innerHeight - 8) return false;
      const p = new DOMPoint(x, y).matrixTransform(inverse);
      return m.hitTestAt(p.x, p.y)?.id === 'tail';
    };
    let best;
    const radius = 115;
    for (let x = home.x - radius; x <= home.x + radius; x += 6) {
      for (let y = home.y - radius; y <= home.y + radius; y += 6) {
        if (!hit(x, y)) continue;
        const hits = [-24, -18, -12, -6, 0, 6, 12, 18, 24].filter(dx => hit(x + dx, y)).length;
        const distance = Math.hypot(x - home.x, y - home.y);
        if (!best || hits > best.hits || (hits === best.hits && distance < best.distance)) {
          best = { point: [x, y], hits, distance };
        }
      }
    }
    if (!best) throw new Error('首次躲避停稳后没有可见尾羽触点');
    const trace = window.qaRub = { center: best.point, startChordHits: best.hits, active: true, peak: 0, samples: [] };
    const original = m.tailRub.sample;
    m.tailRub.sample = function (x, y, t, contact) {
      const triggered = original.call(this, x, y, t, contact);
      trace.samples.push({ x, y, t, contact, triggered });
      return triggered;
    };
    requestAnimationFrame(function record() {
      if (!trace.active) return;
      trace.peak = Math.max(trace.peak, m.mood.pout);
      const [x, y] = trace.center;
      if (m.pointer.active && !hit(x, y)) {
        search: for (const r of [5, 10, 18, 28, 41, 58, 82, 115]) {
          for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, r], [r, -r], [-r, -r]]) {
            if (!hit(x + dx, y + dy)) continue;
            trace.center = [x + dx, y + dy];
            break search;
          }
        }
      }
      requestAnimationFrame(record);
    });
    return trace.center;
  });
}

async function watchPointer(page) {
  await page.evaluate(() => {
    window.qaPointer = [];
    const workspace = document.querySelector('.wrap');
    for (const type of ['pointerdown', 'pointerup', 'pointermove', 'pointercancel']) {
      workspace.addEventListener(type, event => {
        window.qaPointer.push({ type, trusted: event.isTrusted, pointer: event.pointerType, time: event.timeStamp });
      }, { capture: true });
    }
  });
  return async () => {
    const trace = await page.evaluate(() => window.qaPointer);
    const down = trace.find(e => e.type === 'pointerdown'), up = trace.find(e => e.type === 'pointerup');
    assert(down && up && trace.every(e => e.trusted && e.pointer === 'touch' && e.type !== 'pointercancel'), JSON.stringify(trace));
    return { moves: trace.filter(e => e.type === 'pointermove').length, elapsedMs: up.time - down.time };
  };
}

module.exports = { structure, nativeCases, mobileCases };
