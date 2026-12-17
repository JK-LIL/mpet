// Run from the checkout with: node lab/test/work-avatar.cjs [screenshot-directory]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {launchChromium} = require('../../tools/check-headless-gl.cjs');

const lab = path.resolve(__dirname, '..');
const out = process.argv[2];
const mime = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml'};
const source = 'https://mera-work.test';

async function openAvatar(browser, query = '', missingArt = false, size = 640) {
  const page = await browser.newPage({viewport: {width: size, height: size}, isMobile: true, hasTouch: true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${source}/**`, async route => {
    const url = new URL(route.request().url());
    const file = path.join(lab, url.pathname);
    if ((missingArt && url.pathname.startsWith('/assets/avatar/')) || !fs.existsSync(file)) {
      await route.fulfill({status: 404, body: 'missing asset'});
    } else {
      await route.fulfill({path: file, contentType: mime[path.extname(file)]});
    }
  });
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = cb => raf(time => { if (!window.freezeWorkFrames) cb(time); });
  });
  await page.goto(`${source}/index.html?embed=avatar&avatarState=working&renderer=svg&debug=1${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.meraAvatarReady === 'true');
  return {page, errors};
}

async function verifyCycle(page, fullArt) {
  return page.evaluate(async fullArt => {
    const stage = document.querySelector('#stage');
    const laptop = stage.querySelector('[data-avatar-prop="laptop"]');
    const paws = stage.querySelector('[data-avatar-prop="typing-paws"]');
    const original = stage.querySelector('[data-part="limbs"]');
    const screen = laptop.querySelector('#screen');
    const light = screen.querySelector('#screen-light');
    const keyboard = laptop.querySelector('#keyboard');
    const keyboardPath = fullArt ? keyboard.querySelector('path:nth-child(2)') : keyboard;
    const screenGlass = screen.querySelector('#screen-glass') ?? screen.firstElementChild;
    const typing = [...paws.querySelectorAll('[data-typing-paw]')].map(wrap => ({
      pivot: wrap.getAttribute('data-pivot').split(' ').map(Number),
      motion: wrap.querySelector('[data-typing-motion]'),
      shadow: wrap.querySelector('[data-typing-shadow]'),
    }));
    const check = (pass, message) => { if (!pass) throw new Error(message); };
    const colors = new Set();
    const samples = [];
    window.freezeWorkFrames = true;
    check(window.__mera.avatar.hasArt === fullArt, 'wrong asset variant');
    const getSnapshot = async node => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '135 600 400 216');
      svg.setAttribute('width', '400');
      svg.setAttribute('height', '216');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      const defs = node.closest('[data-avatar-prop]').querySelector('defs');
      if (defs) svg.append(defs.cloneNode(true));
      svg.append(node.cloneNode(true));
      const src = new XMLSerializer().serializeToString(svg);
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
      await image.decode();
      const canvas = new OffscreenCanvas(400, 216);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, 400, 216).data;
    };
    window.__mera.render(0);
    const screenPixels = await getSnapshot(screen);
    const innerGlass = ((690 - 600) * 400 + 230 - 135) * 4;
    check(screenPixels[innerGlass + 3] === 255, 'glass center reveals what is behind it');
    const darkRed = screenPixels[innerGlass];
    for (let i = 0; i <= 48; i++) {
      window.__mera.render(155 * i * 2 * Math.PI / 48);
      check(getComputedStyle(original).display === 'none', 'original resting paws visible while typing');
      check(!screen.hasAttribute('opacity') && getComputedStyle(screenGlass).opacity === '1', 'screen glass must remain opaque');
      check(!keyboard.hasAttribute('transform'), 'keyboard must not move independently of its hinge');
      colors.add(light.getAttribute('opacity'));
      const y = typing.map(({pivot, motion, shadow}) => {
        const [px, py] = pivot;
        const matrix = motion.transform.baseVal.consolidate().matrix;
        const root = new DOMPoint(px, py).matrixTransform(matrix);
        check(Math.hypot(root.x - px, root.y - py) < 0.001, 'wrist detached from its pivot');
        const cx = shadow.cx.baseVal.value, cy = shadow.cy.baseVal.value;
        check(!shadow.hasAttribute('transform'), 'key shadow moved off the keyboard');
        check(keyboardPath.isPointInFill(new DOMPoint(cx, cy)), 'key shadow center outside the deck');
        const tip = new DOMPoint(cx, cy).matrixTransform(matrix);
        check(keyboardPath.isPointInFill(tip), 'toe contact outside the deck');
        return tip.y;
      });
      for (const {motion} of typing) {
        const pawPixels = await getSnapshot(motion);
        for (let p = 3; p < pawPixels.length; p += 4) {
          if (pawPixels[p] > 12 && screenPixels[p] > 12) {
            const pixel = (p - 3) / 4;
            throw new Error(`screen and paw overlap at sample ${i}, world point ${135 + pixel % 400}, ${600 + Math.floor(pixel / 400)}`);
          }
        }
      }
      samples.push(y);
    }
    check(colors.size >= 8, 'watch for a static light overlay');
    const brightPixels = await getSnapshot(screen);
    check(brightPixels[innerGlass + 3] === 255, 'glass became translucent as it brightened');
    check(Math.abs(brightPixels[innerGlass] - darkRed) >= 2, 'the light did not change visible glass color');
    check(samples[12][0] < samples[36][0] - 6 && samples[36][1] < samples[12][1] - 6, 'paws did not alternate pressing and lifting');
    check(samples[12][0] < samples[0][0] && samples[12][1] > samples[0][1], 'wrong phase offset');
    const rows = samples[0].map((_, index) => samples.map(row => row[index]));
    return rows.map(row => [Math.min(...row), Math.max(...row)]);
  }, fullArt);
}

async function verifyRestoration(page, startHidden = false) {
  for (const state of ['happy', 'shy', 'idle', 'working', 'idle']) {
    const visuals = await page.evaluate(state => {
      window.meraAvatarSetState(state);
      window.__mera.render(700);
      const visible = selector => getComputedStyle(document.querySelector(selector)).display !== 'none';
      return [visible('#stage [data-part="limbs"]'), visible('#stage [data-avatar-prop="laptop"]'),
        visible('#stage [data-avatar-prop="typing-paws"]'), visible('#stage [data-part="chest-ruff"]')];
    }, state);
    const working = state === 'working';
    assert.deepEqual(visuals, [!working && !startHidden, working, working, true], state);
  }
}

(async () => {
  const browser = await launchChromium();
  try {
    const {page, errors} = await openAvatar(browser);
    const leftMotion = '[data-typing-paw="left"] [data-typing-motion]';
    const initialTransform = await page.locator(leftMotion).getAttribute('transform');
    await page.waitForFunction(({leftMotion, initialTransform}) =>
      document.querySelector(leftMotion).getAttribute('transform') !== initialTransform, {leftMotion, initialTransform});
    const range = await verifyCycle(page, true);
    if (out) {
      fs.mkdirSync(out, {recursive: true});
      for (const [label, random, at] of [['serious', .65, 0], ['effort', .05, 155 * Math.PI / 2], ['expect', .95, 155 * Math.PI * 1.5]]) {
        const expression = await page.evaluate(({random, at}) => {
          const original = Math.random;
          Math.random = () => random;
          try {
            window.meraAvatarSetState('idle');
            window.meraAvatarSetState('working');
            window.__mera.render(at);
            return window.__mera.avatar.faceAsset;
          } finally { Math.random = original; }
        }, {random, at});
        assert.equal(expression, label);
        await page.screenshot({path: path.join(out, `${label}.png`), omitBackground: true});
      }
    }
    await verifyRestoration(page);
    assert.deepEqual(errors, []);
    await page.close();

    const small = await openAvatar(browser, '', false, 104);
    if (out) await small.page.screenshot({path: path.join(out, 'working-104.png'), omitBackground: true});
    await verifyRestoration(small.page);
    assert.deepEqual(small.errors, []);
    await small.page.close();

    const fallback = await openAvatar(browser, '&hide=limbs', true, 104);
    await verifyCycle(fallback.page, false);
    await verifyRestoration(fallback.page, true);
    assert.deepEqual(fallback.errors, []);
    console.log('49 phases each (authored and placeholder); opaque isolated screen, fixed deck/shadows, no wrist/screen overlap; working → happy/shy/idle restored.');
    console.log('Toe Y ranges (world units):', JSON.stringify(range));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
