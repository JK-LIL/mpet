#!/usr/bin/env node
/**
 * Build the optional Android fast-path script for pre-rendered expression atlases.
 *
 *   python3 tools/export-atlas-webp.py /tmp/mera-atlas-webp
 *   node tools/bundle-gpu-atlas.mjs /tmp/mera-atlas-webp
 *
 * Output: dist/gpu-atlas-prebuilt.js (classic script, no module/fetch needed).
 * Only the four atlas pages are embedded. Static parts and the five expression
 * single-part textures still generate at runtime. The HTML bundle stays free of
 * base64. Serve this file next to mera-lab.html and opt in with
 * ?embed=pet&renderer=gpu&gpuAtlas=prebuilt.
 */
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ATLAS = join(ROOT, 'lab/assets/expression/atlas.json');
const OUTPUT = join(ROOT, 'dist/gpu-atlas-prebuilt.js');
const VERSION = 1;

function textFingerprint(text) {
  // Keep in sync with textFingerprint() in lab/js/gpu-assets.js.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function webpDimensions(data, name) {
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error(`${name} 不是 WebP`);
  }
  let offset = 12;
  while (offset + 8 <= data.length) {
    const type = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (payload + size > data.length) break;
    if (type === 'VP8X' && size >= 10) {
      return {
        width: 1 + data.readUIntLE(payload + 4, 3),
        height: 1 + data.readUIntLE(payload + 7, 3),
      };
    }
    if (type === 'VP8L' && size >= 5) {
      const bits = data.readUInt32LE(payload + 1);
      return {width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff)};
    }
    if (type === 'VP8 ' && size >= 10) {
      return {width: data.readUInt16LE(payload + 6) & 0x3fff, height: data.readUInt16LE(payload + 8) & 0x3fff};
    }
    offset = payload + size + (size & 1);
  }
  throw new Error(`${name} 缺少可识别的 WebP 尺寸`);
}

function main() {
  const webpDir = process.argv[2] ? resolve(process.argv[2]) : null;
  const output = process.argv[3] ? resolve(process.argv[3]) : OUTPUT;
  if (!webpDir) {
    throw new Error('用法：node tools/bundle-gpu-atlas.mjs <export-atlas-webp 输出目录> [输出文件]');
  }
  const atlasText = readFileSync(ATLAS, 'utf8');
  const atlas = JSON.parse(atlasText);
  if (atlas?.version !== 1 || !Array.isArray(atlas.pages) || atlas.pages.length === 0) {
    throw new Error('atlas.json 缺少有效 pages');
  }
  if (!Number.isFinite(atlas.scale) || !Number.isFinite(atlas.partScale) || atlas.padding !== 2) {
    throw new Error('atlas.json 缺少有效 scale / partScale / padding');
  }
  const pages = atlas.pages.map(({file, width, height}, index) => {
    const name = `${basename(file, '.png')}.webp`;
    const data = readFileSync(join(webpDir, name));
    const size = webpDimensions(data, name);
    if (size.width !== width || size.height !== height) {
      throw new Error(`${name} 尺寸 ${size.width}×${size.height} 与清单 ${width}×${height} 不一致`);
    }
    if (data.toString('ascii', 12, 16) !== 'VP8L') {
      throw new Error(`${name} 不是无损 VP8L WebP`);
    }
    return {width, height, type: 'image/webp', data: data.toString('base64')};
  });
  const payload = {version: VERSION, signature: textFingerprint(atlasText), pages};
  const source = `window.__meraGpuAtlasPrebuilt = ${JSON.stringify(payload)};\n`;
  mkdirSync(dirname(output), {recursive: true});
  writeFileSync(output, source);
  console.log(`  内联 ${pages.length} 张预烘焙表情图集（无损 WebP），清单签名 ${payload.signature}`);
  console.log(`  输出 ${(Buffer.byteLength(source) / 1024 / 1024).toFixed(2)} MB → ${output}`);
}

main();
