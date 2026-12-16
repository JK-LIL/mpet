#!/usr/bin/env node
/** 把 Lab 的样式、SVG 母版、GPU 资源和 ES 模块嵌入离线文件。 */
import {readFileSync, writeFileSync, mkdirSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join, posix} from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LAB = join(ROOT, 'lab');
const OUT = join(ROOT, 'dist');
const ENTRY = 'main.js';
const moduleName = file => `mera-lab/${file}`;

function read(relative) {
  return readFileSync(join(LAB, relative), 'utf8');
}

function inlineModules(entry) {
  const imports = Object.create(null);
  const pending = [entry];
  for (const file of pending) {
    if (Object.hasOwn(imports, moduleName(file))) continue;
    // Lab 的导入声明处于行首。重写模块路径，保留浏览器原生 ESM 作用域和导出语义。
    const code = read(`js/${file}`).replace(
      /(^[\t ]*(?:import[\t ]+(?:[^'";]*?\sfrom\s+)?|export[\t ]+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s+from\s+))(['"])(\.[^'"\n]+)\2/gm,
      (_, statement, quote, path) => {
        const dependency = posix.normalize(posix.join(posix.dirname(file), path));
        if (dependency.startsWith('../') || !dependency.endsWith('.js')) throw new Error(`无法内联模块 ${path}`);
        pending.push(dependency);
        return `${statement}${quote}${moduleName(dependency)}${quote}`;
      },
    );
    imports[moduleName(file)] = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  }
  return imports;
}

function scriptJSON(value) {
  // HTML 的 script 原始文本元素会识别结束标签，即使其中存放的是 JSON 字符串。
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function main() {
  const base = 'assets/parts';
  const manifest = read(`${base}/parts.json`);
  const {parts} = JSON.parse(manifest);
  const assets = {
    [`${base}/parts.json`]: manifest,
    [`${base}/hit.json`]: read(`${base}/hit.json`),
  };
  for (const {file} of parts) assets[`${base}/${file}`] = read(`${base}/${file}`);
  let binaryCount = 0;
  function embedImage(folder, file) {
    const relative = posix.normalize(`${folder}/${file}`);
    if (!relative.startsWith(`${folder}/`) || !/\.(png|webp)$/.test(relative)) {
      throw new Error(`无效 GPU 图片路径 ${file}`);
    }
    const mime = relative.endsWith('.webp') ? 'image/webp' : 'image/png';
    assets[relative] = `data:${mime};base64,${readFileSync(join(LAB, relative)).toString('base64')}`;
    binaryCount++;
  }
  if (existsSync(join(LAB, 'assets/gpu/manifest.json'))) {
    const folder = 'assets/gpu';
    const text = read(`${folder}/manifest.json`);
    assets[`${folder}/manifest.json`] = text;
    for (const entry of Object.values(JSON.parse(text).parts)) embedImage(folder, entry.file);
  }
  if (existsSync(join(LAB, 'assets/expression/atlas.json'))) {
    const folder = 'assets/expression';
    const text = read(`${folder}/atlas.json`);
    const atlas = JSON.parse(text);
    assets[`${folder}/atlas.json`] = text;
    const pages = atlas.pages ?? atlas.images ?? [];
    for (const page of pages) embedImage(folder, typeof page === 'string' ? page : page.file);
    for (const entry of Object.values(atlas.parts ?? {})) embedImage(folder, entry.file);
  }
  const imports = inlineModules(ENTRY);

  const html = read('index.html');
  const styleTag = /<link\b[^>]*\bhref=["']css\/lab\.css["'][^>]*>/i;
  const entryTag = /<script\b[^>]*\bsrc=["']js\/main\.js["'][^>]*>\s*<\/script>/i;
  if (!styleTag.test(html) || !entryTag.test(html)) throw new Error('Lab 页面缺少样式或入口');
  const out = html
    .replace(styleTag, () => `<style>\n${read('css/lab.css')}\n</style>`)
    .replace(entryTag, () => `<script type="application/json" id="mera-assets">${scriptJSON(assets)}</script>
<script type="importmap">${scriptJSON({imports})}</script>
<script type="module">import '${moduleName(ENTRY)}';</script>`);

  mkdirSync(OUT, {recursive: true});
  writeFileSync(join(OUT, 'mera-lab.html'), out);
  console.log(`  内联 ${parts.length} 个 SVG 部件、${binaryCount} 张 GPU 图片、命中数据和 ${Object.keys(imports).length} 个 ES 模块`);
  console.log(`  输出 ${(Buffer.byteLength(out) / 1024 / 1024).toFixed(2)} MB → dist/mera-lab.html`);
}

main();
