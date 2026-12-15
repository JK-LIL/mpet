#!/usr/bin/env node
/**
 * bundle-lab.mjs
 *
 * 把 lab/ 打包成一个**单文件 HTML**，双击就能打开（不需要起服务器）。
 *
 * 为什么要这样：ES module 在 file:// 下会被浏览器拦掉，而部件又依赖 fetch。
 * 打包时把 CSS 内联、把全部部件 SVG 变成 data URL 塞进 JS、把模块按依赖顺序拼起来，
 * 于是 file:// 直接可用。
 *
 * 输出：dist/mera-lab.html
 *
 * 用法：node tools/bundle-lab.mjs
 */

import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LAB = join(ROOT, 'lab');
const OUT = join(ROOT, 'dist');

/** 拼装顺序 = 依赖顺序 */
const JS_ORDER = ['util.js', 'config.js', 'physics.js', 'warp.js', 'gl.js', 'scene.js', 'reactions.js', 'main.js'];

function stripModuleSyntax(src, name) {
  return src
    .split('\n')
    .filter((line) => !/^\s*import\s.+from\s+['"].+['"];?\s*$/.test(line))
    .map((line) => line.replace(/^export\s+(class|function|const|let|var|async)\b/, '$1'))
    .join('\n')
    .replace(/\bexport\s*\{[^}]*\};?/g, '')
    .replace(/\n{3,}/g, '\n\n');
}

function main() {
  const partsJson = JSON.parse(readFileSync(join(LAB, 'assets', 'parts', 'parts.json'), 'utf8'));
  const css = readFileSync(join(LAB, 'css', 'lab.css'), 'utf8');
  const html = readFileSync(join(LAB, 'index.html'), 'utf8');

  // 部件 SVG 内联成对象
  const embed = {};
  for (const p of partsJson.parts) {
    embed[p.id] = {
      id: p.id,
      kind: p.kind,
      svg: readFileSync(join(LAB, 'assets', 'parts', p.file), 'utf8'),
    };
  }
  console.log(`  内联部件 ${Object.keys(embed).length} 个 (${(JSON.stringify(embed).length / 1024).toFixed(0)} KB)`);

  // 内联版 loader：直接吃上面那份 embed，不起请求
  const inlineLoader = `
/** 单文件版 loader：部件已经内联，直接用 data URL 解码 */
const EMBEDDED = ${JSON.stringify(embed)};

const __stage = document.createElement('div');
__stage.style.cssText = 'position:absolute;left:-99999px;top:0';
document.documentElement.appendChild(__stage);

function svgToImage(svg) {
  const img = new Image();
  img.decoding = 'sync';
  const p = new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('内联部件解码失败'));
  });
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  __stage.appendChild(img);
  return p;
}

function alphaBounds(canvas) {
  const c = canvas.getContext('2d', {willReadFrequently: true});
  const {width, height} = canvas;
  const data = c.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > 2) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : {x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1};
}

const RS = 1.5;

/** 低分辨率 alpha 掩码：只判断手指压在哪块颜料上（和 lab/js/loader.js 保持一致） */
function buildHitMask(crop) {
  const scale = Math.min(1, 220 / Math.max(crop.width, crop.height));
  const w = Math.max(1, Math.round(crop.width * scale));
  const h = Math.max(1, Math.round(crop.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const cx = c.getContext('2d', {willReadFrequently: true});
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(crop, 0, 0, w, h);
  const data = cx.getImageData(0, 0, w, h).data;
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  return {w, h, data: alpha};
}

async function loadParts() {
  const ids = ${JSON.stringify(Object.keys(embed))};
  const imgs = ids.map((id) => svgToImage(EMBEDDED[id].svg));
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const img = await imgs[i];
    const full = document.createElement('canvas');
    full.width = Math.round(1280 * RS);
    full.height = Math.round(900 * RS);
    const fctx = full.getContext('2d');
    fctx.imageSmoothingQuality = 'high';
    fctx.drawImage(img, 0, 0, full.width, full.height);
    const b = alphaBounds(full);
    if (!b) continue;
    const crop = document.createElement('canvas');
    crop.width = b.w;
    crop.height = b.h;
    crop.getContext('2d').drawImage(full, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
    const wb = {x: b.x / RS, y: b.y / RS, w: b.w / RS, h: b.h / RS};
    out.push({id, kind: EMBEDDED[id].kind, canvas: crop, hit: buildHitMask(crop), pr: RS, offset: {x: wb.x, y: wb.y}, bounds: wb});
  }
  return out;
}
`;

  const js = JS_ORDER.map((f) =>
    stripModuleSyntax(readFileSync(join(LAB, 'js', f), 'utf8'), f),
  ).join('\n\n/* ---------------------------------- */\n\n');

  // 从 HTML 里抠出 body 内容（去掉 script / link）
  const bodyMatch = html.match(/<body>([\s\S]*?)<\/body>/);
  const body = bodyMatch[1].replace(/<script[\s\S]*?<\/script>/g, '').trim();

  const out = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Mera · 动效 Lab（单文件版）</title>
<link rel="icon" href="data:,">
<style>
${css}
</style>
</head>
<body>
${body}
<script type="module">
${inlineLoader}

${js}
</script>
</body>
</html>
`;

  mkdirSync(OUT, {recursive: true});
  const file = join(OUT, 'mera-lab.html');
  writeFileSync(file, out);
  console.log(`  输出 ${(Buffer.byteLength(out) / 1024 / 1024).toFixed(2)} MB → dist/mera-lab.html`);
}

main();
