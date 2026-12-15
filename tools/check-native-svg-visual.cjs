// Side-by-side visual evidence for the native SVG migration.
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { PNG } = require('/opt/dsha-headless-153-pw163/node_modules/playwright-core/lib/utilsBundle.js');

async function plate(folder, name, a, b) {
  const [left, right] = [a, b].map(buffer => PNG.sync.read(buffer));
  const image = new PNG({ width: left.width + right.width + 8, height: Math.max(left.height, right.height) });
  image.data.fill(255);
  PNG.bitblt(left, image, 0, 0, left.width, left.height, 0, 0);
  PNG.bitblt(right, image, 0, 0, right.width, right.height, left.width + 8, 0);
  await fs.writeFile(path.join(folder, name), PNG.sync.write(image));
}

async function compareVisuals(context, { open, source, r9, master, folder, device, probes }) {
  const results = [];
  let currentStatic;
  for (const [probe, steps] of Object.entries(probes)) {
    const options = { probe, steps, set: 'breathAmp:0' };
    const grab = async page => {
      const view = await page.evaluate(() => {
        const { s, tx, ty, dpr, availW } = window.__mera.cam;
        return { width: Math.floor(availW / dpr), height: window.innerHeight, s: s / dpr, tx: tx / dpr, ty: ty / dpr };
      });
      const image = await page.screenshot({ clip: { x: 0, y: 0, width: view.width, height: view.height }, scale: 'css' });
      return { image, view };
    };
    const before = await open(context, r9, options, grab);
    const after = await open(context, source, options, grab);
    const filename = `${device}-${probe}-r9-left-native-right.png`;
    await plate(folder, filename, before.image, after.image);
    results.push(filename);
    if (probe === 'idle') currentStatic = await open(context, source, { ...options, static: 1 }, grab);
  }
  const raw = await fs.readFile(master, 'utf8');
  const start = raw.indexOf('<svg');
  const end = raw.indexOf('>', start);
  const { width, height, tx, ty, s } = currentStatic.view;
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width, height });
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      body{margin:0;background:#e7dcf7;overflow:hidden}svg{display:block}
    </style><svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><g transform="translate(${tx} ${ty}) scale(${s})">
    ${raw.slice(start, end).replace(/\s(width|height)="[^"]+"/g, '')} width="1280" height="900">${raw.slice(end + 1)}</g></svg>`);
    const design = await page.screenshot({ scale: 'css' });
    const filename = `${device}-master-left-native-static-right.png`;
    await plate(folder, filename, design, currentStatic.image);
    results.push(filename);
  } finally { await page.close(); }
  return results;
}

module.exports = { compareVisuals };
