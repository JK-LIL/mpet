#!/usr/bin/env node
// Rebuild hit.json from the current part SVGs: node tools/export-hit.cjs
const {readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {launchChromium} = require('./check-headless-gl.cjs');

const PARTS = join(__dirname, '..', 'lab', 'assets', 'parts');
const RASTER_SCALE = 1.5;
const MASK_LIMIT = 220;

// This runs in Chromium. Match the r9 loader's raster, crop, and smoothing steps.
async function sampleParts({parts, viewBox, rasterScale, maskLimit}) {
  function canvas(width, height) {
    const result = document.createElement('canvas');
    result.width = width;
    result.height = height;
    return result;
  }

  const [, , worldWidth, worldHeight] = viewBox;
  const full = canvas(Math.round(worldWidth * rasterScale), Math.round(worldHeight * rasterScale));
  const fullContext = full.getContext('2d');
  fullContext.imageSmoothingQuality = 'high';
  const result = [];
  for (const {id, svg} of parts) {
    const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'}));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      fullContext.clearRect(0, 0, full.width, full.height);
      fullContext.drawImage(image, 0, 0, full.width, full.height);
    } finally {
      URL.revokeObjectURL(url);
    }
    const rgba = fullContext.getImageData(0, 0, full.width, full.height).data;
    let left = full.width;
    let top = full.height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < full.height; y++) {
      for (let x = 0; x < full.width; x++) {
        if (rgba[(y * full.width + x) * 4 + 3] <= 2) continue;
        if (x < left) left = x;
        if (y < top) top = y;
        if (x > right) right = x;
        if (y > bottom) bottom = y;
      }
    }
    if (right < 0) throw new Error(`Part ${id} has no visible pixels`);

    const crop = canvas(right - left + 1, bottom - top + 1);
    crop.getContext('2d').drawImage(full, left, top, crop.width, crop.height, 0, 0, crop.width, crop.height);
    const scale = Math.min(1, maskLimit / Math.max(crop.width, crop.height));
    const w = Math.max(1, Math.round(crop.width * scale));
    const h = Math.max(1, Math.round(crop.height * scale));
    const mask = canvas(w, h).getContext('2d', {willReadFrequently: true});
    mask.imageSmoothingEnabled = true;
    mask.imageSmoothingQuality = 'high';
    mask.drawImage(crop, 0, 0, w, h);
    const pixels = mask.getImageData(0, 0, w, h).data;

    // Each row is a uint8 run count followed by uint8 [start, length, value]
    // tuples. Skipped columns are zero. Keep both runtime hit thresholds.
    const runs = [];
    for (let y = 0; y < h; y++) {
      const rowStart = runs.length;
      runs.push(0);
      const valueAt = x => {
        const alpha = pixels[(y * w + x) * 4 + 3];
        return alpha >= 32 ? 32 : alpha > 24 ? 25 : 0;
      };
      let x = 0;
      while (x < w) {
        const start = x;
        const value = valueAt(x++);
        while (x < w && valueAt(x) === value) x++;
        if (value === 0) continue;
        runs.push(start, x - start, value);
        runs[rowStart]++;
      }
    }
    const bounds = {
      x: left / rasterScale,
      y: top / rasterScale,
      w: crop.width / rasterScale,
      h: crop.height / rasterScale,
    };
    result.push({id, bounds, w, h, runs});
  }
  return result;
}

async function main() {
  const manifest = JSON.parse(readFileSync(join(PARTS, 'parts.json'), 'utf8'));
  const parts = manifest.parts.map(({id, file}) => ({id, svg: readFileSync(join(PARTS, file), 'utf8')}));
  const browser = await launchChromium();
  let masks;
  try {
    const page = await browser.newPage();
    masks = await page.evaluate(sampleParts, {
      parts, viewBox: manifest.viewBox, rasterScale: RASTER_SCALE, maskLimit: MASK_LIMIT,
    });
  } finally {
    await browser.close();
  }
  const data = Object.fromEntries(masks.map(({id, bounds, w, h, runs}) => [
    id, {bounds, hit: {w, h, data: Buffer.from(runs).toString('base64')}},
  ]));
  const json = JSON.stringify(data, null, 2) + '\n';
  writeFileSync(join(PARTS, 'hit.json'), json);
  console.log(`hit.json: ${masks.length} parts, ${Buffer.byteLength(json)} bytes`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
