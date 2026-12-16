#!/usr/bin/env node
'use strict';

// node tools/check-paw-whole.cjs OUT baseline|candidate|natural [svg|gpu ...]
// One Chromium, offline file, real CDP touch; obtain the exclusive window first.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { launchChromium } = require('./check-headless-gl.cjs');
const oldSha = '712080bde001eb80b804ad97d4c8190a3fbc43e2f73e97810ae69fc06b4aff5c';
const viewport = { width: 390, height: 844 };
const anchors = { left: { ball: [265, 704], scanX: 270, pad: [271, 768] }, right: { ball: [463, 704], scanX: 458, pad: [457, 768] } };
const dt = 1 / 60;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function install(anchors) {
  const m = window.__mera, wrap = document.querySelector('.wrap');
  const qa = window.qaPawWhole = { events: [], side: 'left' };
  const mesh = () => m.scene.items.find(p => p.id === 'limbs').mesh;
  // The actual rendered grid is split along the upper-right to lower-left
  // diagonal. Interpolate the authored point on that triangle, not a dot or meter.
  function warped([x, y]) {
    const g = mesh(), u = (x - g.bx) / g.dx, v = (y - g.by) / g.dy;
    const j = Math.floor(u), k = Math.floor(v), a = u - j, b = v - k;
    const i = k * (g.cols + 1) + j, s = g.cols + 1;
    const vertices = a+b <= 1 ? [[i, 1-a-b], [i+1, a], [i+s, b]] : [[i+1, 1-b], [i+s, 1-a], [i+s+1, a+b-1]];
    return ['x', 'y'].map(axis => vertices.reduce((sum, [index, weight]) => sum + g.parts[index][axis] * weight, 0));
  }
  function convert([x, y], toCss) {
    const r = wrap.getBoundingClientRect(), c = m.cam;
    return toCss ? [r.left + (c.tx + x*c.s)*r.width/c.cw, r.top + (c.ty + y*c.s)*r.height/c.ch]
      : [((x-r.left)*c.cw/r.width-c.tx)/c.s, ((y-r.top)*c.ch/r.height-c.ty)/c.s];
  }
  function hit(w) { return { top: m.hitTestAt(...w)?.id ?? null, pawSide: m.pawSideAt(...w) }; }
  qa.point = kind => {
    const authored = anchors[qa.side][kind], world = warped(authored);
    return { authored, world, css: convert(world, true), ...hit(world) };
  };
  qa.scan = () => [700, 705, 710, 715, 720].map(y => {
    const authored = [anchors[qa.side].scanX, y], world = warped(authored);
    return { authored, world, css: convert(world, true), ...hit(world) };
  });
  qa.state = () => ({ t: m.state.t, now: performance.now(), paw: m.paw,
    pointer: { id: m.pointer.id, active: m.pointer.active, zone: m.pointer.zone },
    ball: qa.point('ball'), pad: qa.point('pad'),
    oppositeBall: warped(anchors[qa.side === 'left' ? 'right' : 'left'].ball) });
  qa.observeNatural = () => {
    qa.frames = [];
    function tick(raf) {
      qa.frames.push({raf, ...qa.state()});
      if (qa.frames.length > 240) qa.frames.shift();
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  };
  qa.step = (count, dt) => Array.from({ length: count }, () => {
    m.state.t += dt;
    m.simulate(dt);
    m.render();
    return qa.state();
  });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture']) {
    for (const before of [true, false]) window.addEventListener(type, e => {
      if (e.pointerType !== 'touch') return;
      const css = [e.clientX, e.clientY], world = convert(css, false);
      qa.events.push({ type, before, trusted: e.isTrusted, primary: e.isPrimary, id: e.pointerId,
        timeStamp: e.timeStamp, css, world, ...hit(world), domCapture: wrap.hasPointerCapture(e.pointerId), state: qa.state() });
    }, before);
  }
}

const downAfter = events => events.filter(e => !e.before && e.type === 'pointerdown');
const moveAfter = events => events.filter(e => !e.before && e.type === 'pointermove');
const deltaY = (a, b, point = 'ball') => b[point].world[1] - a[point].world[1];
const nameFor = ({ side, phase, kind }) => `${side}-${phase}-${kind}`;

async function check(browser, renderer, bundle, output, report) {
  const result = { renderer, cases: [], errors: [], network: [] };
  report.renderers.push(result);
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true, isMobile: true, offline: true });
  const page = await context.newPage();
  page.on('request', req => { if (/^https?:/i.test(req.url())) result.network.push(req.url()); });
  page.on('pageerror', e => result.errors.push(e.message));
  page.on('console', e => { if (e.type() === 'error') result.errors.push(e.text()); });
  const cdp = await context.newCDPSession(page);
  const address = pathToFileURL(bundle);
  address.search = new URLSearchParams({ debug: '1', renderer, set: 'breathAmp:0' });
  let touching = false;
  async function send(type, p) {
    if (p) assert(p.every((v, i) => Number.isFinite(v) && v > 1 && v < (i ? viewport.height : viewport.width) - 1), `触点出界 ${p}`);
    const pointerType = {touchStart: 'pointerdown', touchMove: 'pointermove', touchEnd: 'pointerup', touchCancel: 'pointercancel'}[type];
    const token = await page.evaluate(() => ({length: window.qaPawWhole.events.length,
      id: window.__mera.pointer.id, cy: window.qaPawWhole.events.findLast(e => !e.before && e.type === 'pointerdown')?.css[1]}));
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{x: p[0], y: p[1], id: 1}] : [] });
    touching = type === 'touchStart' || type === 'touchMove';
    // CDP ACK can precede DOM delivery, particularly on SwiftShader.
    // The failed baseline ball still sends pointer events, but has no paw distance.
    await page.waitForFunction(({pointerType, token, p}) => {
      const e = window.qaPawWhole.events.slice(token.length).find(e => !e.before && e.type === pointerType && e.trusted &&
        (pointerType === 'pointerdown' ? e.state.pointer.id === e.id : e.id === token.id));
      if (!e) return false;
      if (!p) return window.__mera.pointer.id === null;
      if (Math.hypot(e.css[0] - p[0], e.css[1] - p[1]) > 2) return false;
      if (pointerType === 'pointermove' && e.state.paw.capturedSide !== null) {
        return Math.abs(e.state.paw.distanceCss - Math.abs(p[1] - token.cy)) <= 2;
      }
      return true;
    }, {pointerType, token, p}, {polling: 10, timeout: 5000});
  }
  const state = () => page.evaluate(() => window.qaPawWhole.state());
  const step = (count = 1) => page.evaluate(([n, dt]) => window.qaPawWhole.step(n, dt), [count, dt]);
  const offset = ([x, y], dy) => [x, y + dy];
  const shot = (row, label) => page.screenshot({path: path.join(output, `${renderer}-${row.name}-${label}.png`), timeout: 20000});
  try {
    await page.goto(address.href, {waitUntil: 'load', timeout: 45000});
    await page.waitForFunction(() => window.__mera?.scene && !document.getElementById('loading') && !window.__mera.assetLoading && window.__mera.state.t > 0,
      null, {timeout: 90000});
    result.boot = await page.evaluate(() => ({renderer: window.__mera.activeRenderer, protocol: location.protocol,
      viewport: [innerWidth, innerHeight, devicePixelRatio], assets: window.__mera.assetLoadState,
      gpu: window.__mera.gpuRenderer?.diagnostics ?? null}));
    assert.deepEqual([result.boot.renderer, result.boot.protocol, ...result.boot.viewport], [renderer, 'file:', 390, 844, 2]);
    await page.evaluate(install, anchors);
    async function reset(side) {
      await page.evaluate(() => { window.__mera.state.frozen = false; });
      await page.waitForFunction(() => window.__mera.pointer.id === null && window.__mera.paw.phase === 'idle', null, {timeout: 12000});
      await page.evaluate(side => { window.__mera.state.frozen = true; window.qaPawWhole.side = side; window.qaPawWhole.events = []; }, side);
      await step(20);
    }
    function test(row, label, ok, actual) { row.checks.push({ label, ok: !!ok, actual }); }
    function checkGesture(row, down, move, kind) {
      const side = row.side;
      test(row, 'trusted direct topmost paw on pointerdown', down?.trusted && down.primary && down.top === 'limbs' && down.pawSide === side,
        down && {trusted: down.trusted, top: down.top, hitSide: down.pawSide});
      test(row, 'paw captured during pointerdown', down?.domCapture && down.state.pointer.id === down.id &&
        down.state.paw.active && down.state.paw.capturedSide === side && (row.phase === 'rest' || down.state.paw.startSource === 'current'),
        down && {domCapture: down.domCapture, captured: down.state.paw.capturedSide, source: down.state.paw.startSource});
      test(row, 'first move belongs to same new touch and captured paw', move?.trusted && move.id === down?.id && move.domCapture &&
        move.state.pointer.id === move.id && move.state.paw.capturedSide === side && move.state.paw.distanceCss > 30,
        move && {touchId: move.id, captured: move.state.paw.capturedSide, distanceCss: move.state.paw.distanceCss});
      test(row, 'touch started on requested mesh region', down && Math.hypot(...down.css.map((v, i) => v - row.target.css[i])) < 2, {kind, target: row.target.css, actual: down?.css});
    }
    if (report.mode === 'natural') {
      await page.evaluate(() => window.qaPawWhole.observeNatural());
      const take = (predicate, arg) => page.waitForFunction(predicate, arg, {polling: 'raf', timeout: 5000})
        .then(async handle => { try { return await handle.jsonValue(); } finally { await handle.dispose(); } });
      for (const side of Object.keys(anchors)) {
        const row = {side, phase: 'natural', kind: 'ball', name: `${side}-natural-ball`, checks: []};
        result.cases.push(row);
        try {
          await page.waitForFunction(() => window.__mera.pointer.id === null && window.__mera.paw.phase === 'idle', null, {timeout: 12000});
          await page.evaluate(side => { const q = window.qaPawWhole; q.side = side; q.events = []; q.frames = []; }, side);
          row.rest = await state();
          await send('touchStart', row.rest.pad.css);
          await send('touchMove', offset(row.rest.pad.css, 48));
          row.seed = await take(side => {
            const f = window.qaPawWhole.frames.at(-1);
            return f?.paw.capturedSide === side && f.paw.stretchY > 26 ? f : false;
          }, side);
          await send('touchEnd');
          row.chosen = await take(() => {
            const f = window.qaPawWhole.frames.at(-1);
            return f?.paw.phase === 'rebound' && f.paw.stretchY > 8 ? f : false;
          });
          row.target = row.chosen.ball;
          await send('touchStart', row.target.css);
          const drag = 16;
          await send('touchMove', offset(row.target.css, drag));
          row.moves = await take(() => {
            const q = window.qaPawWhole;
            const m = q.events.findLast(e => !e.before && e.type === 'pointermove');
            if (!m) return false;
            const samples = q.frames.filter(f => f.now > m.state.now && f.pointer.id === m.id);
            return samples.at(-1)?.now - m.state.now >= 230 ? samples : false;
          });
          await shot(row, 'held');
          await send('touchEnd');
          const trace = await page.evaluate(() => window.qaPawWhole.events);
          const pre = trace.filter(e => e.before && e.type === 'pointerdown')[1];
          const down = downAfter(trace)[1], move = moveAfter(trace)[1];
          test(row, 'new trusted down captured same side from current visible ball during natural rebound',
            pre?.state.paw.phase === 'rebound' && pre.state.pointer.id === null && down?.trusted && down.primary &&
            down.top === 'limbs' && down.pawSide === side && down.domCapture && down.state.pointer.id === down.id &&
            down.state.paw.active && down.state.paw.capturedSide === side && down.state.paw.startSource === 'current',
            down && {phase: pre?.state.paw.phase, stretchY: pre?.state.paw.stretchY, top: down.top, hitSide: down.pawSide,
              capturedSide: down.state.paw.capturedSide, source: down.state.paw.startSource});
          test(row, 'new touch alone owns its first 16-CSS move', move?.trusted && move.id === down?.id && move.domCapture &&
            move.state.paw.capturedSide === side && Math.abs(move.state.paw.distanceCss - drag) <= 2 &&
            row.moves.every(f => f.pointer.id === move.id && f.paw.capturedSide === side),
            move && {id: move.id, capturedSide: move.state.paw.capturedSide, distanceCss: move.state.paw.distanceCss});
          if (move) {
            const early = row.moves.filter(f => f.now - move.state.now < 125);
            const displacement = f => deltaY(move.state, f);
            const earlyMax = early.length ? Math.max(...early.map(displacement)) : null;
            const held = displacement(row.moves.at(-1));
            test(row, 'actual ball mesh follows natural first move instead of continuing rebound', earlyMax > 0.6 && held > 2.5,
              {first: displacement(row.moves[0]), earlyMax, held, frames: row.moves.length, dtMs: row.moves.map(f => f.now - move.state.now)});
          }
        } catch (e) {
          row.error = e.stack;
        } finally {
          if (touching) await send('touchCancel');
          row.events = await page.evaluate(() => window.qaPawWhole.events);
          row.pass = !row.error && row.checks.length === 3 && row.checks.every(c => c.ok);
          console.log(`${renderer} ${row.name}: ${row.pass ? 'PASS' : 'FAIL'} ${row.error ?? JSON.stringify(row.checks.filter(c => !c.ok))}`);
        }
      }
      return;
    }
    const configurations = Object.keys(anchors).flatMap(side => [
      {side, phase: 'rest', kind: 'ball'}, {side, phase: 'rest', kind: 'pad'},
      ...['initial', 'negative', 'return'].map(phase => ({side, phase, kind: 'ball'})),
    ]);
    for (const config of configurations) {
      const row = {...config, name: nameFor(config), checks: []};
      result.cases.push(row);
      let trace;
      try {
        await reset(row.side);
        row.rest = await state();
        row.authoredBallHits = await page.evaluate(() => window.qaPawWhole.scan());
        if (row.phase === 'rest') {
          row.target = row.rest[row.kind];
          await send('touchStart', row.target.css);
          await send('touchMove', offset(row.target.css, 38));
          row.first = (await step())[0];
          row.held = (await step(19)).at(-1);
          if (row.kind === 'ball') await shot(row, 'held');
          const first = deltaY(row.rest, row.first, row.kind), held = deltaY(row.rest, row.held, row.kind);
          test(row, 'grabbed rendered region materially follows drag', first > 0.3 && held > (row.kind === 'ball' ? 5 : 10), {first, held});
          test(row, 'opposite ball stays put', Math.abs(row.held.oppositeBall[1] - row.rest.oppositeBall[1]) < 2, {before: row.rest.oppositeBall, after: row.held.oppositeBall});
        } else {
          // Seed rebound from the pad in both builds: the old bundle cannot grab
          // the ball to seed its own rebound. No hit-dependent point search.
          const pad = row.rest.pad.css;
          await send('touchStart', pad);
          await send('touchMove', offset(pad, 48));
          row.seed = (await step(18)).at(-1);
          await send('touchEnd');
          let sawNegative = false;
          row.rebound = [];
          for (let n = 0; n < 34; n++) {
            const f = (await step())[0], y = f.paw.stretchY;
            row.rebound.push(f);
            if (y < -4) sawNegative = true;
            if (f.paw.phase !== 'rebound') continue;
            if ((row.phase === 'initial' && !sawNegative && y > 8) || (row.phase === 'negative' && y < -4) ||
                (row.phase === 'return' && sawNegative && y > 2)) {
              row.chosen = f;
              break;
            }
          }
          assert(row.chosen, `未观测到 ${row.phase} 回弹相位`);
          row.target = row.chosen.ball;
          if (row.phase === 'initial') await shot(row, 'rebound');
          const dy = row.phase === 'negative' ? 38 : -38;
          await send('touchStart', row.target.css);
          row.afterDown = await state();
          await send('touchMove', offset(row.target.css, dy));
          row.first = (await step())[0];
          row.early = (await step(2)).at(-1);
          row.held = (await step(16)).at(-1);
          if (row.phase === 'initial') await shot(row, 'redirected');
          const sign = Math.sign(dy);
          const shift = f => sign * deltaY(row.chosen, f);
          test(row, 'new down preserves displayed ball before first move', Math.abs(shift(row.afterDown)) < 0.5,
            {jump: shift(row.afterDown)});
          test(row, 'first move redirects actual ball mesh, persists instead of locking old contour',
            shift(row.first) > 0.12 && shift(row.early) > 0.6 && shift(row.held) > 4,
            {first: shift(row.first), threeSteps: shift(row.early), held: shift(row.held)});
        }
        await send('touchEnd');
        trace = await page.evaluate(() => window.qaPawWhole.events);
        const starts = downAfter(trace), moves = moveAfter(trace), n = row.phase === 'rest' ? 0 : 1;
        if (n) {
          const pre = trace.filter(e => e.before && e.type === 'pointerdown')[1];
          test(row, 'seed release and actual new pointerdown during rebound', starts.length === 2 &&
            trace.some(e => !e.before && e.type === 'pointerup' && e.id === starts[0]?.id && e.timeStamp <= starts[1]?.timeStamp) &&
            pre?.state.paw.phase === 'rebound' && pre.state.pointer.id === null,
            pre && {phase: pre.state.paw.phase, previousPointer: pre.state.pointer.id, starts: starts.map(e => e.id)});
        }
        checkGesture(row, starts[n], moves[n], row.kind);
      } catch (e) {
        row.error = e.stack;
      } finally {
        if (touching) await send('touchCancel');
        row.events = trace ?? await page.evaluate(() => window.qaPawWhole.events);
        row.pass = !row.error && row.checks.length > 0 && row.checks.every(c => c.ok);
        console.log(`${renderer} ${row.name}: ${row.pass ? 'PASS' : 'FAIL'} ${row.error ?? JSON.stringify(row.checks.filter(c => !c.ok))}`);
      }
    }
  } finally {
    await cdp.detach();
    await context.close();
  }
}

async function main() {
  const [out, mode, ...renderersArg] = process.argv.slice(2);
  assert(out && ['baseline', 'candidate', 'natural'].includes(mode), 'Usage: node tools/check-paw-whole.cjs OUT baseline|candidate|natural [svg|gpu ...]');
  const renderers = renderersArg.length ? renderersArg : mode === 'candidate' ? ['svg', 'gpu'] : ['svg'];
  assert(renderers.every(r => ['svg', 'gpu'].includes(r)) && new Set(renderers).size === renderers.length);
  const output = path.resolve(out), bundle = path.resolve(process.env.MERA_QA_BUNDLE || path.join(__dirname, '../dist/mera-lab.html'));
  const before = await fs.readFile(bundle), sha256 = hash(before);
  if (mode === 'baseline') assert.equal(sha256, oldSha, '基线离线包 SHA 变化，不得当成原始包测试');
  else assert.notEqual(sha256, oldSha, '候选仍是基线包');
  const report = { mode, bundle, sha256, bytes: before.length, renderers: [], method: mode === 'natural'
    ? 'Trusted Chromium CDP touch under unmodified application rAF: read the live ball mesh during natural rebound and verify current direct capture and follow-through. No freeze or manual simulation.'
    : 'Trusted Chromium CDP touch. Freeze automatic physics, then step original simulate/render at 60 Hz to obtain deterministic rebound phases; no product state injection beyond the clock and freeze. Record the highest runtime hit, semantic paw capture, and actual triangular mesh sample.' };
  await fs.mkdir(output, {recursive: true});
  let browser;
  try {
    browser = await launchChromium();
    report.chromium = browser.version();
    for (const renderer of renderers) await check(browser, renderer, bundle, output, report);
  } catch (e) { report.error = e.stack; }
  finally {
    if (browser) { await browser.close(); report.browserClosed = !browser.isConnected(); }
    report.afterSha256 = hash(await fs.readFile(bundle));
    report.pass = !report.error && report.browserClosed && report.sha256 === report.afterSha256 &&
      report.renderers.length === renderers.length && report.renderers.every(r => !r.errors.length && !r.network.length &&
        r.cases.length === (mode === 'natural' ? 2 : 10) && r.cases.every(c => c.pass));
    await fs.writeFile(path.join(output, 'raw.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Raw: ${path.join(output, 'raw.json')} | browser closed=${report.browserClosed} | ${report.pass ? 'PASS' : 'FAIL'}`);
    if (!report.pass) process.exitCode = 1;
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
