#!/usr/bin/env node
// node tools/export-expression-atlas.cjs [输出目录] [样张目录] [图集倍率]
// 使用 Chromium 离线采样。运行时从 SVG 与导出清单重建纹理。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createServer} = require('node:http');
const path = require('node:path');
const {launchChromium} = require('./check-headless-gl.cjs');

const root = path.resolve(__dirname, '..', 'lab');
const ids = ['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed'];
const DEFAULT_SCALE = 0.6;
const PART_SCALE = 1.5;
const axes = {
  face: [0, 1 / 32, 1 / 16, 1 / 8, 3 / 16, 1 / 4, 3 / 8, 1 / 2, 5 / 8,
    3 / 4, 7 / 8, 15 / 16, 31 / 32, 1],
  closure: [0, 1 / 32, 1 / 16, 1 / 8, 3 / 16, 1 / 4, 5 / 16, 3 / 8, 13 / 32, 7 / 16,
    15 / 32, 1 / 2, 17 / 32, 9 / 16, 19 / 32, 5 / 8, 21 / 32, 11 / 16, 3 / 4, 13 / 16,
    7 / 8, 15 / 16, 1],
  drop: [0, 1],
};
const verification = [
  {name: 'neutral', face: 0, closure: 0, drop: 0},
  {name: 'near-neutral', face: 0.015, closure: 0.02, drop: 0},
  {name: 'annoyed-open', face: 1, closure: 0, drop: 0},
  {name: 'half-open', face: 0.52, closure: 0.22, drop: 0},
  {name: 'half-closed', face: 0.54, closure: 0.61, drop: 0},
  {name: 'tail-blink', face: 0.68, closure: 0.52, drop: 0.5},
  {name: 'closed', face: 1, closure: 1, drop: 0},
];

async function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><meta charset="utf-8"><svg id="stage"></svg>');
        return;
      }
      const filename = path.resolve(root, `.${url.pathname}`);
      if (!filename.startsWith(root + path.sep)) throw new Error('资源路径无效');
      if (filename.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
      res.end(await fs.readFile(filename));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return server;
}

async function exportPages(page, sampleDirectory, scale) {
  return page.evaluate(async ({ids, axes, verification, scale, partScale}) => {
    const {loadParts} = await import('/js/loader.js');
    const {bindExpression} = await import('/js/svg-expression.js');
    const {createGPUExpression} = await import('/js/gpu-expression.js');
    const items = (await loadParts()).filter(part => ids.includes(part.id)).map(part => ({id: part.id, part}));
    const svgNS = 'http://www.w3.org/2000/svg';
    const limit = 2048;
    const gutter = 2;
    const faceIds = ids.slice(0, 2);
    const eyeIds = ids.slice(2);
    const pick = list => items.filter(item => list.includes(item.id));
    const canvas = (width, height) => Object.assign(document.createElement('canvas'), {width, height});
    const inverseSmooth = t => 0.5 - Math.sin(Math.asin(1 - 2 * t) / 3);
    const poseInputs = (face, closure, drop) => {
      const t = Math.min(1, closure / 0.4);
      const maxDrop = t * t * (3 - 2 * t);
      const naturalDrop = drop > 0 && closure > 0;
      return {P: {expressionPreview: face, eyePreview: naturalDrop ? Math.max(0, closure - 0.4 * inverseSmooth(drop * maxDrop)) : closure},
        mood: {poutBlink: naturalDrop ? inverseSmooth(closure) : 0}};
    };
    const sourceBounds = subset => {
      const boxes = subset.map(({part: {bounds}}) => bounds);
      const left = Math.floor(Math.min(...boxes.map(b => b.x))) - 16;
      const top = Math.floor(Math.min(...boxes.map(b => b.y))) - 16;
      return [left, top, Math.ceil(Math.max(...boxes.map(b => b.x + b.w))) + 16 - left,
        Math.ceil(Math.max(...boxes.map(b => b.y + b.h))) + 16 - top];
    };
    function rasterizer(list, pixelScale) {
      const subset = pick(list);
      const bounds = sourceBounds(subset);
      const width = Math.ceil(bounds[2] * pixelScale);
      const height = Math.ceil(bounds[3] * pixelScale);
      const surface = canvas(width, height);
      const ctx = surface.getContext('2d', {willReadFrequently: true});
      const svg = document.createElementNS(svgNS, 'svg');
      const defs = document.createElementNS(svgNS, 'defs');
      const art = document.createElementNS(svgNS, 'g');
      svg.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:inkscape', 'http://www.inkscape.org/namespaces/inkscape');
      svg.setAttribute('viewBox', bounds.join(' '));
      svg.setAttribute('width', width);
      svg.setAttribute('height', height);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.append(defs, art);
      const serializer = new XMLSerializer();
      async function raster() {
        defs.replaceChildren(...subset.flatMap(({part}) => [...part.defs.children].map(node => node.cloneNode(true))));
        art.replaceChildren(...subset.flatMap(({id, part}) => {
          const root = part.group.cloneNode(true);
          const next = part.group.nextElementSibling;
          return id === 'face-pout' && next?.getAttribute('data-expr-runtime') === 'mouth'
            ? [root, next.cloneNode(true)] : [root];
        }));
        const xml = serializer.serializeToString(svg);
        const url = URL.createObjectURL(new Blob([xml], {type: 'image/svg+xml'}));
        const image = new Image();
        try {
          image.src = url;
          await image.decode();
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(image, 0, 0);
        } catch (error) {
          const xmlError = new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror');
          throw new Error(`无法栅格化 ${list.join(', ')} (${width}×${height}): ${xmlError?.textContent ?? error.message}`);
        } finally {
          URL.revokeObjectURL(url);
        }
        const pixels = ctx.getImageData(0, 0, width, height);
        let left = width, top = height, right = -1, bottom = -1;
        for (let i = 3; i < pixels.data.length; i += 4) {
          if (!pixels.data[i]) continue;
          const x = ((i - 3) / 4) % width;
          const y = Math.floor((i - 3) / 4 / width);
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
        if (left < gutter || top < gutter || right + gutter >= width || bottom + gutter >= height || right < 0) {
          throw new Error(`表情绘制范围无效 ${list.join(', ')} ${left},${top},${right},${bottom}`);
        }
        return {pixels, clip: [left - gutter, top - gutter, right + gutter + 1, bottom + gutter + 1]};
      }
      function world([left, top, right, bottom]) {
        const sx = bounds[2] / width, sy = bounds[3] / height;
        return [bounds[0] + left * sx, bounds[1] + top * sy, (right - left) * sx, (bottom - top) * sy];
      }
      return {raster, world};
    }
    const parts = {};
    const files = {};
    for (const id of ids) {
      const source = rasterizer([id], partScale);
      const {pixels, clip} = await source.raster();
      const [left, top, right, bottom] = clip;
      const width = right - left, height = bottom - top;
      const preview = canvas(width, height);
      preview.getContext('2d').putImageData(pixels, -left, -top);
      const file = `${id}.png`;
      const [x, y, w, h] = source.world(clip);
      parts[id] = {file, bounds: {x, y, w, h}, width, height};
      files[file] = preview.toDataURL('image/png');
    }
    const binding = bindExpression(items);
    function apply(face, closure, drop) {
      binding.update({forceStatic: true, ...poseInputs(face, closure, drop)});
    }
    const sources = {face: rasterizer(faceIds, scale), eyes: rasterizer(eyeIds, scale)};
    const faceSamples = [];
    const eyeSamples = [];
    for (const face of axes.face) {
      apply(face, 0, 0);
      faceSamples.push(await sources.face.raster());
    }
    for (const drop of axes.drop) for (const closure of axes.closure) for (const face of axes.face) {
      const index = eyeSamples.length % (axes.closure.length * axes.face.length);
      if (drop && (closure === 0 || closure >= 0.93)) {
        eyeSamples.push(eyeSamples[index]);
      } else {
        apply(face, closure, drop);
        eyeSamples.push(await sources.eyes.raster());
      }
    }

    const pages = [];
    const pageCanvases = [];
    function pack(samples, source) {
      const unique = [...new Set(samples)].map(sample => {
        const [left, top, right, bottom] = sample.clip;
        return {sample, left, top, w: right - left, h: bottom - top};
      }).sort((a, b) => b.h - a.h || b.w - a.w);
      const batches = [];
      for (const frame of unique) {
        let batch = batches.at(-1);
        let shelf = batch?.shelves.at(-1);
        if (!shelf || frame.w + shelf.width > limit) {
          if (!batch || batch.height + frame.h > limit) {
            batch = {height: 0, width: 0, shelves: [], frames: []};
            batches.push(batch);
          }
          shelf = {y: batch.height, width: 0};
          batch.shelves.push(shelf);
          batch.height += frame.h;
        }
        batch.frames.push({...frame, x: shelf.width, y: shelf.y});
        shelf.width += frame.w;
        batch.width = Math.max(batch.width, shelf.width);
      }
      const lookup = new Map();
      for (const {width, height, frames} of batches) {
        const preview = canvas(width, height);
        const ctx = preview.getContext('2d');
        const page = pages.length;
        const file = `atlas-${page}.png`;
        for (const {sample, x, y, w, h, left, top} of frames) {
          ctx.putImageData(sample.pixels, x - left, y - top, left, top, w, h);
          lookup.set(sample, {page, bounds: source.world(sample.clip), rect: [x, y, w, h]});
        }
        pages.push({file, width, height});
        pageCanvases.push(preview);
        files[file] = preview.toDataURL('image/png');
      }
      return {frames: samples.map(sample => lookup.get(sample))};
    }
    const tracks = {face: pack(faceSamples, sources.face), eyes: pack(eyeSamples, sources.eyes)};
    const padding = gutter;
    const decodedBytes = [...pages, ...Object.values(parts)].reduce((sum, {width, height}) => sum + width * height * 4, 0);
    const manifest = {version: 1, scale, partScale, axes, pages, tracks, parts, padding, decodedBytes};
    const samples = {};
    if (verification.length) {
      const expression = createGPUExpression(manifest, pageCanvases);
      const original = rasterizer(ids, 1.25);
      const [x, y, w, h] = sourceBounds(items);
      const renderScale = 1.25;
      const base = canvas(Math.ceil(w * renderScale), Math.ceil(h * renderScale));
      const baseCtx = base.getContext('2d', {willReadFrequently: true});
      const add = canvas(base.width, base.height);
      const addCtx = add.getContext('2d');
      for (const {name, face, closure, drop} of verification) {
        apply(face, closure, drop);
        const {pixels} = await original.raster();
        baseCtx.putImageData(pixels, 0, 0);
        samples[`${name}-svg.png`] = base.toDataURL('image/png');
        const args = {items, forceStatic: true, ...poseInputs(face, closure, drop)};
        baseCtx.clearRect(0, 0, base.width, base.height);
        for (const id of ['face', 'eyes-open']) {
          addCtx.clearRect(0, 0, add.width, add.height);
          addCtx.globalCompositeOperation = 'lighter';
          const {frames} = expression(items.find(item => item.id === id), args);
          if (!frames.length || frames.length > 4 || Math.abs(frames.reduce((sum, frame) => sum + frame.alpha, 0) - 1) > 1e-8) {
            throw new Error(`帧插值权重无效 ${name} ${id}`);
          }
          for (const {gpu, alpha} of frames) {
            const [gx, gy, gw, gh] = gpu.bounds;
            addCtx.globalAlpha = alpha;
            addCtx.drawImage(gpu.image, ...gpu.rect, (gx - x) * base.width / w, (gy - y) * base.height / h,
              gw * base.width / w, gh * base.height / h);
          }
          baseCtx.drawImage(add, 0, 0);
        }
        samples[`${name}-atlas.png`] = base.toDataURL('image/png');
      }
    }
    binding.destroy();
    return {manifest, files, samples};
  }, {ids, axes, scale, partScale: PART_SCALE, verification: sampleDirectory ? verification : []});
}

async function writeImages(directory, images) {
  await fs.mkdir(directory, {recursive: true});
  await Promise.all(Object.entries(images).map(([file, image]) => {
    assert(image.startsWith('data:image/png;base64,'), `PNG 编码失败 ${file}`);
    return fs.writeFile(path.join(directory, file), Buffer.from(image.slice(22), 'base64'));
  }));
}

async function main() {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'assets', 'expression');
  const sampleDirectory = process.argv[3] && process.argv[3] !== '-' ? path.resolve(process.argv[3]) : null;
  const scale = process.argv[4] === undefined ? DEFAULT_SCALE : Number(process.argv[4]);
  if (![0.5, 0.6, 0.75].includes(scale)) throw new Error(`不支持的图集倍率 ${scale}`);
  const server = await serve();
  let browser;
  try {
    browser = await launchChromium();
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const {manifest, files, samples} = await exportPages(page, sampleDirectory, scale);
    await writeImages(output, files);
    if (sampleDirectory) await writeImages(sampleDirectory, samples);
    await fs.writeFile(path.join(output, 'atlas.json'), JSON.stringify(manifest) + '\n');
    const bytes = manifest.pages.reduce((sum, {width, height}) => sum + width * height * 4, 0);
    console.log(`表情图集 ${manifest.pages.length} 页，若全部驻留则约 ${(bytes / 1024 ** 2).toFixed(1)} MiB RGBA`);
    console.log(output);
  } finally {
    await browser?.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
