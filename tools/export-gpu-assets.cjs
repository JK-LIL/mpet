#!/usr/bin/env node
// node tools/export-gpu-assets.cjs [output directory] [interactive|1|1.5|2]
const {mkdirSync, readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {launchChromium} = require('./check-headless-gl.cjs');

const ASSETS = join(__dirname, '..', 'lab', 'assets');
const INPUT = join(ASSETS, 'parts');
const OUTPUT = join(ASSETS, 'gpu');
const VERSION = 1;
const PADDING = 4;
const TEXTURE_LIMIT = 2048;
const INTERACTIVE_SCALES = {
  shadow: 1,
  tail: 1.5,
  haunches: 1,
  ears: 1.5,
  body: 1.5,
  'chest-ruff': 2,
  limbs: 1.5,
  ahoge: 2,
  'hair-wings': 1.5,
  'hair-locks': 2,
};

// Chromium rasterizes the exported SVG directly, including internal <use>, clips and filters.
async function rasterize({parts, viewBox, padding, textureLimit}) {
  const [worldX, worldY, worldWidth, worldHeight] = viewBox;
  const source = document.createElement('canvas');
  const ctx = source.getContext('2d', {willReadFrequently: true});
  const parser = new DOMParser();
  const serializer = new XMLSerializer();
  const results = [];

  for (const {id, svg, scale} of parts) {
    source.width = worldWidth * scale;
    source.height = worldHeight * scale;
    const root = parser.parseFromString(svg, 'image/svg+xml').documentElement;
    if (root.localName !== 'svg') throw Error(`${id}: invalid SVG`);
    // Rasterize the complete viewport on the same pixel grid as the runtime.
    root.setAttribute('width', source.width);
    root.setAttribute('height', source.height);
    const url = URL.createObjectURL(new Blob([serializer.serializeToString(root)], {type: 'image/svg+xml'}));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      ctx.clearRect(0, 0, source.width, source.height);
      ctx.drawImage(image, 0, 0);
    } finally {
      URL.revokeObjectURL(url);
    }

    const pixels = ctx.getImageData(0, 0, source.width, source.height).data;
    let left = source.width, top = source.height, right = -1, bottom = -1;
    for (let y = 0; y < source.height; y++) {
      for (let x = 0; x < source.width; x++) {
        // Even alpha = 1 belongs to the texture. Low-alpha filter fringes are visible on light coats.
        if (pixels[(y * source.width + x) * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    if (right < 0) throw Error(`${id}: no visible pixels`);
    if (left === 0 || top === 0 || right === source.width - 1 || bottom === source.height - 1) {
      throw Error(`${id}: art reaches the SVG viewport edge; check for clipped blur before exporting`);
    }

    const contentWidth = right - left + 1;
    const contentHeight = bottom - top + 1;
    const texture = document.createElement('canvas');
    texture.width = contentWidth + padding * 2;
    texture.height = contentHeight + padding * 2;
    if (Math.max(texture.width, texture.height) > textureLimit) {
      throw Error(`${id}: ${texture.width}×${texture.height} exceeds texture limit ${textureLimit}`);
    }
    texture.getContext('2d').drawImage(source, left, top, contentWidth, contentHeight,
      padding, padding, contentWidth, contentHeight);
    results.push({
      id,
      scale,
      bounds: {
        x: worldX + (left - padding) / scale,
        y: worldY + (top - padding) / scale,
        w: texture.width / scale,
        h: texture.height / scale,
      },
      width: texture.width,
      height: texture.height,
      png: texture.toDataURL('image/png').slice('data:image/png;base64,'.length),
    });
  }
  return results;
}

async function main() {
  const output = process.argv[2] ?? OUTPUT;
  const profile = process.argv[3] ?? 'interactive';
  if (!['interactive', '1', '1.5', '2'].includes(profile)) throw Error(`Invalid GPU texture profile: ${profile}`);
  const source = JSON.parse(readFileSync(join(INPUT, 'parts.json'), 'utf8'));
  const parts = source.parts.filter(({id}) => Object.hasOwn(INTERACTIVE_SCALES, id));
  if (parts.length !== Object.keys(INTERACTIVE_SCALES).length || new Set(parts.map(({id}) => id)).size !== parts.length) {
    throw Error('Expected exactly one SVG for each static GPU part');
  }
  const browser = await launchChromium();
  let textures;
  try {
    const page = await browser.newPage();
    textures = await page.evaluate(rasterize, {
      parts: parts.map(({id, file}) => ({
        id, svg: readFileSync(join(INPUT, file), 'utf8'),
        scale: profile === 'interactive' ? INTERACTIVE_SCALES[id] : Number(profile),
      })),
      viewBox: source.viewBox, padding: PADDING, textureLimit: TEXTURE_LIMIT,
    });
  } finally {
    await browser.close();
  }

  mkdirSync(output, {recursive: true});
  const manifest = {version: VERSION, padding: PADDING, parts: {}};
  let totalBytes = 0;
  for (const {id, scale, bounds, width, height, png} of textures) {
    const file = `${id}.png`;
    const data = Buffer.from(png, 'base64');
    writeFileSync(join(output, file), data);
    manifest.parts[id] = {file, scale, bounds, width, height, bytes: data.length};
    totalBytes += data.length;
    console.log(`${file}: ${scale}×, ${width}×${height}, ${data.length} bytes`);
  }
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`${textures.length} GPU textures, ${totalBytes} bytes total`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
