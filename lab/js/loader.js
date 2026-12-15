/**
 * loader.js —— 加载部件并光栅化
 *
 * 部件 SVG 是设计稿切线导出的（tools/export-parts.mjs）。
 * 这里把每个部件画进一张离屏 canvas，然后**按 alpha 通道自动裁出有效区域**，
 * 这样既省显存，也顺手得到部件的精确包围盒（不需要手写坐标）。
 */

const W = 1280;
const H = 900;
/** 光栅化倍率：比世界坐标大一点，放大显示时才不糊（1.5 约等于 1.5× 超采样） */
const RS = 1.5;

function getSync(url) {
  const x = new XMLHttpRequest();
  x.open('GET', url, false);
  x.send(null);
  if (x.status !== 200) throw new Error('HTTP ' + x.status + ' ' + url);
  return x.responseText;
}

/**
 * 关键细节：图片必须在 window load 之前插进 DOM，
 * 否则无头浏览器截图会在图片解码完成之前就把画面截走。
 */
const stage = document.createElement('div');
stage.style.cssText = 'position:absolute;left:-99999px;top:0;width:1280px;height:900px;overflow:hidden';
document.documentElement.appendChild(stage);

function loadImage(url) {
  const img = new Image();
  img.decoding = 'sync';
  const p = new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败: ' + url));
  });
  img.src = url;
  stage.appendChild(img);
  return p;
}

/** 找出 canvas 里非透明像素的包围盒 */
function alphaBounds(canvas) {
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  const {width, height} = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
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
  if (x1 < 0) return null;
  return {x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1};
}


/**
 * 低分辨率 alpha 掩码：只用于判断手指压在哪块颜料上。
 * 全尺寸每帧逐部件 getImageData 太贵，裁到 220px 左右足够区分耳朵、尾巴和身体。
 */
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

/**
 * @param {string} base 部件目录
 * @returns {Promise<Array>} [{id, kind, canvas, offset:{x,y}, bounds:{x,y,w,h}}]
 */
export async function loadParts(base = 'assets/parts') {
  const manifest = JSON.parse(getSync(`${base}/parts.json`));
  // 先把所有图片请求发出去（同步建好元素），再等它们解码
  const imgs = manifest.parts.map((p) => loadImage(`${base}/${p.file}`));
  const out = [];

  for (let pi = 0; pi < manifest.parts.length; pi++) {
    const p = manifest.parts[pi];
    const img = await imgs[pi];

    // 先整张画到临时 canvas（部件坐标系 = 设计稿坐标系）
    const full = document.createElement('canvas');
    full.width = Math.round(W * RS);
    full.height = Math.round(H * RS);
    const fctx = full.getContext('2d');
    fctx.imageSmoothingQuality = 'high';
    fctx.drawImage(img, 0, 0, full.width, full.height);

    const b = alphaBounds(full);
    if (!b) {
      console.warn(`[loader] ${p.id} 是空的，跳过`);
      continue;
    }

    // 再裁出有效区域，省显存也省变形开销
    const crop = document.createElement('canvas');
    crop.width = b.w;
    crop.height = b.h;
    crop.getContext('2d').drawImage(full, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);

    const worldBounds = {x: b.x / RS, y: b.y / RS, w: b.w / RS, h: b.h / RS};
    out.push({
      id: p.id,
      kind: p.kind,
      canvas: crop,
      hit: buildHitMask(crop),
      pr: RS, // 位图像素 / 世界单位
      offset: {x: worldBounds.x, y: worldBounds.y},
      bounds: worldBounds,
    });
  }

  out.sort((a, b) => manifest.parts.findIndex((p) => p.id === a.id) -
    manifest.parts.findIndex((p) => p.id === b.id));
  return out;
}
