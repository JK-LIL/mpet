#!/usr/bin/env node
/** 把 Lab 的样式、SVG 母版、GPU 资源和 ES 模块嵌入离线文件。 */
import {readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync} from 'node:fs';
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
  // Store only compact geometry/layout metadata. First-load generation draws
  // the bundled SVG into canvases; no PNG/Base64 textures travel in this HTML.
  for (const relative of ['assets/gpu/manifest.json', 'assets/expression/atlas.json']) {
    if (existsSync(join(LAB, relative))) assets[relative] = read(relative);
  }
  // 头像工作形态的 SVG 与单文件包放在同一份资源表里，离线 WebView 不需要网络。
  const avatarDir = 'assets/avatar';
  const avatarFiles = existsSync(join(LAB, avatarDir))
    ? readdirSync(join(LAB, avatarDir)).filter(file => file.endsWith('.svg')).sort()
    : [];
  for (const file of avatarFiles) assets[`${avatarDir}/${file}`] = read(`${avatarDir}/${file}`);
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
  console.log(`  内联 ${parts.length} 个 SVG 部件、${avatarFiles.length} 个头像工作素材、GPU 图集布局（不含 PNG）、命中数据和 ${Object.keys(imports).length} 个 ES 模块`);
  console.log(`  输出 ${(Buffer.byteLength(out) / 1024 / 1024).toFixed(2)} MB → dist/mera-lab.html`);
}

main();
