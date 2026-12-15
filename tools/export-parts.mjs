#!/usr/bin/env node
/**
 * export-parts.mjs
 *
 * 把 design/hd/mera-hd.svg（当前采用的设定稿 r10）切成动效运行时用的部件。
 *
 * 思路：**按元素选取重组**，而不是整份复制再隐藏。
 *  - <defs>（渐变 / 滤镜 / clipPath）整块原样带过去，所以跨元素引用不会断。
 *  - 运行时图层之间的交叉引用已核对：只有 layout 层会 <use> 别的图层
 *    （蜷睡小图复用 ears/body/chest-ruff/ahoge），而 layout 运行时不用。
 *
 * ahoge 层内部还有三个具名子组，必须拆开：
 *   springCurls  → 呆毛（要做弹簧动画）
 *   sweptWings   → 两侧外翘的长发（跟着头走）
 *   partedLocks  → 中分的空气刘海（跟着头走）
 * 所以旧版拆成 hair 与 ahoge 两个部件；r8 再把 hair 拆成 sweptWings / partedLocks，
 * 让两侧长发、中分刘海、呆毛各自有自己的刚度、滞后和摆动相位，摸头时能分开动。
 *
 * r7: 把原来合在一起的 body 再拆成 haunches / body / chest-ruff / limbs / face，
 * 这样每个部件可以有自己的刚度、跟随延迟和被摸时的影响权重。
 *
 * 眼睛从 face 里拆成 eyes-open / eyes-closed 两个可切换部件，支持快速摸头时
 * 闭眼和眨眼。r9 将微恼的口鼻腮红和双眼分别导出为 face-pout 与 eyes-pout，供眨眼时独立切换。
 * 隐藏层的 display:none 只用于母版，重组 SVG 时不会带入。
 *
 * 注意：部件顺序 = SVG 里的 z 序，所以 ahoge(springCurls) 在 hair 两件**之前**。
 *
 * 输出：
 *   lab/assets/parts/<part>.svg
 *   lab/assets/parts/parts.json
 *
 * r10 的 data-expr 表情定位属性原样传递。改母版后重新生成所有触摸轮廓。
 * 用法：node tools/export-parts.mjs && node tools/export-hit.cjs
 */

import {readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, 'design', 'hd', 'mera-hd.svg');
const OUT = join(ROOT, 'lab', 'assets', 'parts');

/** 运行时部件：数组顺序 = 绘制顺序（先画在下面） */
export const PARTS = [
  {id: 'shadow', kind: 'shadow', layers: ['ground-shadow']},
  {id: 'tail', kind: 'chain', layers: ['tail']},
  {id: 'haunches', kind: 'soft', layers: ['haunches']},
  {id: 'ears', kind: 'spring', layers: ['ears']},
  {id: 'body', kind: 'soft', layers: ['body']},
  {id: 'chest-ruff', kind: 'soft', layers: ['chest-ruff']},
  {id: 'limbs', kind: 'soft', layers: ['limbs']},
  // 睁眼与闭眼分开，以便眨眼和快速抚摸时切换。face 仍保留腮红与口鼻。
  {id: 'face', kind: 'soft', layers: ['face'], dropChildren: ['eyeLeft', 'eyeRight']},
  {id: 'face-pout', kind: 'soft', layers: ['face-pout'], dropChildren: ['poutEyes']},
  {id: 'eyes-open', kind: 'eyes', layers: ['face'], onlyChildren: ['eyeLeft', 'eyeRight']},
  {id: 'eyes-pout', kind: 'eyes', layers: ['face-pout'], onlyChildren: ['poutEyes']},
  {id: 'eyes-closed', kind: 'eyes', layers: ['closed-eyes']},
  {id: 'ahoge', kind: 'spring', layers: ['ahoge'], onlyChildren: ['springCurls']},
  {id: 'hair-wings', kind: 'soft', layers: ['ahoge'], onlyChildren: ['sweptWings']},
  {id: 'hair-locks', kind: 'soft', layers: ['ahoge'], onlyChildren: ['partedLocks']},
];

/** 设定稿里有、运行时不要的图层 */
export const EXCLUDED = ['background', 'layout'];

const OPEN_RE = /<g\b[^>]*>/g;

/** 从一个 <g ...> 的起点做深度配对，返回结束下标（含 </g>） */
function matchGroup(src, openStart) {
  let depth = 0;
  OPEN_RE.lastIndex = openStart;
  let t;
  while ((t = OPEN_RE.exec(src))) {
    depth += 1;
    const close = src.indexOf('</g>', t.index + t[0].length);
    void close;
    if (depth === 1) {
      // 从该开标签之后继续数 </g>
      let d = 1;
      const re = /<g\b|<\/g>/g;
      re.lastIndex = t.index + t[0].length;
      let u;
      while ((u = re.exec(src))) {
        d += u[0] === '</g>' ? -1 : 1;
        if (d === 0) return u.index + 4;
      }
    }
  }
  throw new Error('括号配对失败');
}

function findLayer(src, id) {
  const re = new RegExp(`<g id="${id}" inkscape:groupmode="layer"[^>]*>`);
  const m = re.exec(src);
  if (!m) throw new Error(`找不到图层 "${id}"`);
  const start = m.index;
  const innerStart = m.index + m[0].length;
  const end = matchGroup(src, start);
  return {start, innerStart, end, tag: m[0], inner: src.slice(innerStart, end - 4)};
}

/** 找出某段内容里一层深度的 <g id="..."> 子组：返回 [{id, start, end}] */
function childGroups(text) {
  const out = [];
  const re = /<g id="([A-Za-z0-9_-]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(text))) {
    const end = matchGroup(text, m.index);
    out.push({id: m[1], start: m.index, end});
    re.lastIndex = end;
  }
  return out;
}

function main() {
  const src = readFileSync(SRC, 'utf8');
  const defsStart = src.indexOf('<defs>');
  const defsEnd = src.indexOf('</defs>') + '</defs>'.length;
  if (defsStart < 0) throw new Error('没有 <defs>');
  const defs = src.slice(defsStart, defsEnd);

  const header = (w, h) =>
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${w}" height="${h}" viewBox="0 0 1280 900" stroke-linecap="round" stroke-linejoin="round">`;

  // 预取所有图层
  const layerCache = new Map();
  const getLayer = (id) => {
    if (!layerCache.has(id)) layerCache.set(id, findLayer(src, id));
    return layerCache.get(id);
  };

  // 校验：所有要求的图层都存在
  for (const p of PARTS) {
    for (const l of p.layers) getLayer(l);
  }

  mkdirSync(OUT, {recursive: true});

  const manifest = {
    source: 'design/hd/mera-hd.svg',
    sourceSha256: createHash('sha256').update(src).digest('hex'),
    viewBox: [0, 0, 1280, 900],
    excluded: EXCLUDED,
    parts: [],
  };

  for (const p of PARTS) {
    let content = '';
    for (const layerId of p.layers) {
      const L = getLayer(layerId);
      let inner = L.inner;

      if (p.onlyChildren || p.dropChildren) {
        const kids = childGroups(inner);
        if (p.onlyChildren) {
          const keep = kids.filter((k) => p.onlyChildren.includes(k.id));
          if (keep.length !== p.onlyChildren.length) {
            throw new Error(`部件 ${p.id}: 子组 ${p.onlyChildren} 没找全`);
          }
          inner = keep.map((k) => inner.slice(k.start, k.end)).join('');
        } else {
          // 从后往前删，避免下标漂移
          const drop = kids.filter((k) => p.dropChildren.includes(k.id)).sort((a, b) => b.start - a.start);
          if (drop.length !== p.dropChildren.length) {
            throw new Error(`部件 ${p.id}: 要丢弃的子组 ${p.dropChildren} 没找全`);
          }
          for (const k of drop) inner = inner.slice(0, k.start) + inner.slice(k.end);
        }
      }
      content += `<g id="${layerId}" inkscape:groupmode="layer" inkscape:label="${layerId}">${inner}</g>`;
    }

    const svg = `${header(1280, 900)}\n${defs}\n${content}\n</svg>\n`;
    const file = `${p.id}.svg`;
    writeFileSync(join(OUT, file), svg);
    manifest.parts.push({
      id: p.id,
      kind: p.kind,
      layers: p.layers,
      onlyChildren: p.onlyChildren ?? null,
      dropChildren: p.dropChildren ?? null,
      file,
      bytes: Buffer.byteLength(svg),
    });
    console.log(`  ${p.id.padEnd(7)} ${(Buffer.byteLength(svg) / 1024).toFixed(1).padStart(7)} KB  ${file}`);
  }

  writeFileSync(join(OUT, 'parts.json'), JSON.stringify(manifest, null, 2) + '\n');

  // 清掉被拆件替代后遗留的旧部件 SVG，避免 dev-stack 或手动引用到已不存在的图层
  const keep = new Set(manifest.parts.map((p) => p.file));
  for (const f of readdirSync(OUT)) {
    if (f.endsWith('.svg') && !keep.has(f)) {
      unlinkSync(join(OUT, f));
      console.log(`  清理旧部件 ${f}`);
    }
  }

  console.log(`\nsource sha256 ${manifest.sourceSha256}`);
}

main();
